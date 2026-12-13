import { rewriteComponentAssets } from "@virta/render/assets";
import {
  ComponentId,
  componentSourceDocId,
  createComponent,
  DocId,
  projectDoc,
  readComponent,
} from "@virta/schema";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import * as Y from "yjs";
import { ApiProvider } from "../../../app/api-context";
import {
  AssetUrlStoreContext,
  createAssetUrlStore,
  type AssetUrlStore,
  type AssetUrlsRequest,
} from "../../../canvas/frame/useAssetResolver";
import { createSubdocPool } from "../../../collab/subdoc-pool";
import { ProjectDocIdContext, SubdocPoolContext } from "../../../collab/usePageSource";
import { monaco } from "../../../editor/code/monaco-setup";
import { createLockApi } from "../../../locks/lock-api";
import { createLockRequestApi } from "../../../locks/lock-requests-api";
import { createPageLocks } from "../../../locks/page-locks";
import { PageLocksContext } from "../../../locks/usePageLock";
import { fakeCollab, projectFixture } from "../../../test/fake-collab";
import { fakeApi, jsonResponse, type FakeResponse } from "../../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../../ui";
import { ComponentEditor } from "./ComponentEditor";
import type { FrameEnv } from "../../../canvas/frame/frame-env";

/** Frames show their markup and the component definitions they were composed with. */
vi.mock("../../../canvas/frame/frame-env", () => {
  const env: FrameEnv = {
    compose: (input) => {
      const { resolveAsset } = input;
      const components = (input.components ?? []).map((definition) =>
        resolveAsset ? rewriteComponentAssets(definition, resolveAsset) : definition,
      );
      return `<!doctype html><body>${input.source.html}<script type="application/json">${JSON.stringify(
        components,
      )}</script></body>`;
    },
  };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_DOC = DocId.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
const BUTTON = ComponentId.parse("comp00000001");
const SOURCE = componentSourceDocId(PROJECT_DOC, BUTTON);
const LOCK = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
const GRANT = {
  actorId: ME,
  actorKind: "user",
  actorName: "Gabry",
  since: "2026-10-07T10:00:00.000Z",
  token: "t",
};

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

async function setup(
  instances = 0,
  routes: Record<string, FakeResponse> = {},
  assets: AssetUrlStore | null = null,
) {
  const { client, calls } = fakeApi({
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
    [`POST ${LOCK}`]: jsonResponse(GRANT),
    [`POST ${LOCK}/heartbeat`]: jsonResponse(GRANT),
    [`DELETE ${LOCK}`]: jsonResponse({ released: true }),
    [`GET /projects/${PROJECT}/components/${BUTTON}/instances`]: jsonResponse({ instances }),
    ...routes,
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 50 });
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  cleanup = () => locks.stop();
  const project = projectDoc(connection.doc);
  const created = createComponent(
    project,
    {
      id: BUTTON,
      tag: "app-button",
      name: "Button",
      props: [{ name: "label", type: "string", default: "Place order" }],
      slots: [{ name: "", default: "Go" }],
      variants: [{ name: "size", values: ["sm", "md"] }],
    },
    {},
    "user",
  );
  expect(created.ok).toBe(true);
  const screen = await render(
    <StrictMode>
      <ThemeProvider defaultTheme="light">
        <ToastProvider>
          <ApiProvider client={client}>
            <SubdocPoolContext value={pool}>
              <ProjectDocIdContext value={PROJECT_DOC}>
                <PageLocksContext
                  value={{
                    locks,
                    project,
                    role: "admin",
                    requests: createLockRequestApi(client, PROJECT),
                  }}
                >
                  <AssetUrlStoreContext value={assets}>
                    <ComponentEditor
                      project={project}
                      componentId={BUTTON}
                      projectId={PROJECT}
                      projectDocId={PROJECT_DOC}
                      canEdit
                    />
                  </AssetUrlStoreContext>
                </PageLocksContext>
              </ProjectDocIdContext>
            </SubdocPoolContext>
          </ApiProvider>
        </ToastProvider>
      </ThemeProvider>
    </StrictMode>,
  );
  await expect.poll(() => collab.subdoc(SOURCE) !== undefined).toBe(true);
  const template = collab.subdoc(SOURCE)!.getText("template");
  template.insert(0, '<button class="btn"><slot></slot></button>');
  const preview = () => screen.getByTitle("Preview of <app-button>").element() as HTMLIFrameElement;
  if (Object.keys(routes).length === 0) {
    await expect.element(screen.getByRole("button", { name: "Axis" })).toBeEnabled();
  }
  return { screen, project, template, preview, calls };
}

describe("ComponentEditor", () => {
  it("keeps the component grant through StrictMode replay and a variant re-render", async () => {
    const { screen, calls } = await setup();
    const axis = screen.getByRole("button", { name: "Axis" });
    await axis.click();
    await expect.element(screen.getByText("4 variants")).toBeVisible();
    await expect.element(axis).toBeEnabled();
    const requests = () => calls.filter((call) => call.url === LOCK).map((call) => call.method);
    expect(requests()).toEqual(["POST"]);
    await screen.unmount();
    await expect.poll(requests).toEqual(["POST", "DELETE"]);
  });

  it("adds the values of a new variant axis to the playground", async () => {
    const { screen, project } = await setup();
    const playground = screen.getByRole("group", { name: "Playground" });
    await expect.element(playground.getByRole("combobox", { name: "size" })).toBeVisible();
    await expect
      .element(playground.getByRole("combobox", { name: "axis1" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Axis" }).click();
    const axis = playground.getByRole("combobox", { name: "axis1" });
    await expect.element(axis).toBeVisible();
    const options = [...(axis.element() as HTMLSelectElement).options].map((option) => option.text);
    expect(options).toEqual(["All values", "a", "b"]);
    // A value typed on the axis becomes an option, and a cell of the preview.
    await userEvent.type(screen.getByRole("textbox", { name: "Add a value to axis1" }), "c{Enter}");
    await expect
      .poll(() => readComponent(project, BUTTON)?.variants?.[1]?.values)
      .toEqual(["a", "b", "c"]);
    await expect
      .poll(() => [...(axis.element() as HTMLSelectElement).options].map((option) => option.text))
      .toEqual(["All values", "a", "b", "c"]);
    await expect.element(screen.getByText("6 variants")).toBeVisible();
    await axis.selectOptions("c");
    await expect.element(screen.getByText("2 variants")).toBeVisible();
  });

  it("renders every variant with the engine and follows template edits", async () => {
    const { template, preview } = await setup();
    await expect
      .poll(() => preview().srcdoc)
      .toContain('<app-button size="sm" label="Place order">');
    expect(preview().srcdoc).toContain('<app-button size="md" label="Place order">');
    await expect.poll(() => preview().srcdoc).toContain('"template":"<button class=\\"btn\\">');
    template.insert(template.length, "<small>Fast</small>");
    await expect.poll(() => preview().srcdoc).toContain("<small>Fast</small>");
  });

  it("signs the asset references of the template in the preview", async () => {
    const asset = "6f9619ff-8b86-4011-b42d-00c04fc96401";
    const url = `https://render.test/a/${asset}?sig=s1`;
    const requests: AssetUrlsRequest[] = [];
    const store = createAssetUrlStore({
      fetchUrls: (request) => {
        requests.push(request);
        return Promise.resolve({
          ids: new Map([
            [
              asset,
              {
                status: "ready" as const,
                assetId: asset,
                mime: "image/png",
                url,
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              },
            ],
          ]),
          aliases: new Map(),
        });
      },
    });
    store.start();
    try {
      const { template, preview } = await setup(0, {}, store);
      template.insert(template.length, `<img src="asset://${asset}" alt="">`);
      await expect.poll(() => preview().srcdoc).toContain(url.replaceAll("&", "&amp;"));
      expect(requests.some((request) => request.ids.includes(asset))).toBe(true);
      // The component source keeps the reference as written.
      expect(template.toJSON()).toContain(`asset://${asset}`);
    } finally {
      store.stop();
    }
  });

  it("asks before giving a tag in use a new one", async () => {
    const { screen, project } = await setup(3);
    await expect.element(screen.getByText("3 instances in this project")).toBeVisible();
    const tag = screen.getByRole("textbox", { name: "Tag" });
    await tag.fill("other-button");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByText(/^Tags in this library start/))
      .toHaveTextContent('Tags in this library start with "app-"');
    await tag.fill("app-cta");
    await userEvent.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Change the tag?" });
    await expect.element(dialog).toBeVisible();
    // The count comes from the API, across every page and component of the project.
    await expect
      .element(dialog.getByText(/^3 instances use <app-button>/))
      .toHaveTextContent(
        "3 instances use <app-button>. They keep that tag and stop rendering until they are changed to <app-cta>.",
      );
    expect(readComponent(project, BUTTON)?.tag).toBe("app-button");
    await dialog.getByRole("button", { name: "Change tag" }).click();
    await expect.poll(() => readComponent(project, BUTTON)?.tag).toBe("app-cta");
  });

  it("is read only while someone else holds the component lock", async () => {
    const since = "2026-10-07T10:00:00.000Z";
    const { screen, project, template, calls } = await setup(0, {
      [`POST ${LOCK}/force-release`]: jsonResponse({ released: true }),
      [`POST ${LOCK}`]: () =>
        jsonResponse(
          {
            error: {
              code: "locked",
              message: "Locked",
              details: { holder: "Maya Lin", since },
            },
          },
          { status: 423 },
        ),
      [`GET ${LOCK}`]: () =>
        jsonResponse({
          holder: {
            actorId: "22222222-2222-4222-8222-222222222222",
            actorKind: "user",
            actorName: "Maya Lin",
            since,
          },
        }),
    });
    const editor = () => monaco.editor.getEditors()[0];
    await expect
      .poll(() => editor()?.getOption(monaco.editor.EditorOption.readOnly), { timeout: 15000 })
      .toBe(true);
    const before = template.toJSON();
    editor()?.focus();
    await userEvent.keyboard("hello");
    expect(template.toJSON()).toBe(before);
    await expect.element(screen.getByText("Maya Lin")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Axis" })).toBeDisabled();
    await expect.element(screen.getByRole("textbox", { name: "Tag" })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Prop" })).toBeDisabled();
    expect(readComponent(project, BUTTON)?.variants).toHaveLength(1);
    await screen.getByRole("button", { name: "Request control" }).click();
    const dialog = screen.getByRole("dialog", { name: "Request control" });
    await dialog.getByRole("button", { name: "Force release…" }).click();
    expect(calls.some((call) => call.url.endsWith("/force-release"))).toBe(false);
    await dialog.getByRole("button", { name: "Release now" }).click();
    await expect.element(dialog.getByText(/Nobody holds this component/)).toBeVisible();
    expect(calls.some((call) => call.url === `${LOCK}/force-release`)).toBe(true);
  });

  it("refuses a slot name that is not an attribute-like name", async () => {
    const { screen, project } = await setup();
    const name = screen.getByRole("textbox", { name: "Name of slot (default slot)" });
    await name.fill('x" onclick="alert(1)');
    await expect
      .element(screen.getByText(/^Slot names use lowercase letters/).first())
      .toBeVisible();
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    await userEvent.keyboard("{Enter}");
    expect(readComponent(project, BUTTON)?.slots.map((slot) => slot.name)).toEqual([""]);
    await name.fill("icon");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => readComponent(project, BUTTON)?.slots.map((slot) => slot.name))
      .toEqual(["icon"]);
  });

  it("keeps a slot with a name from before the rule editable", async () => {
    const { screen, project } = await setup();
    const stored = project.library.record("components")?.at(BUTTON)?.y.get("slotItems");
    if (!(stored instanceof Y.Map)) throw new Error("no keyed slots");
    const [itemId, item] = [...stored.entries()][0] as [string, unknown];
    if (!(item instanceof Y.Map)) throw new Error("no stored slot");
    item.set("name", "Main Content");
    const name = screen.getByRole("textbox", { name: "Name of slot Main Content" });
    await expect.element(name).toHaveValue("Main Content");
    await expect.element(name).not.toHaveAttribute("aria-invalid", "true");
    await screen.getByRole("textbox", { name: "Default content of Main Content" }).fill("Hello");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => readComponent(project, BUTTON)?.slots.find((slot) => slot.id === itemId))
      .toEqual({ id: itemId, name: "Main Content", default: "Hello" });
  });
});
