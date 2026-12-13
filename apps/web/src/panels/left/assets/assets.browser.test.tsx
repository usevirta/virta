import fontUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2?url";
import { composeFrameDocument } from "@virta/render";
import { createTextStyle } from "@virta/tokens";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useTokenSheet } from "../../../canvas/frame/useTokenSheet";
import { tokenFixture } from "../../../features/tokens/test-fixture";
import { errorResponse, jsonResponse, type FakeCall } from "../../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../../ui";
import { LeftPanelContext, type LeftPanelValue } from "../left-context";
import { ProjectAssetsContext, type ProjectAssets } from "./assets-store";
import { assetFixture, fakeProjectAssets, LIMITS, PROJECT } from "./assets-test-utils";
import { AssetsDrawer, AssetsTab } from "./AssetsPanel";
import type { ProjectDocAccessor } from "@virta/schema";

const HERO = "c0c0c0c0-0000-4000-8000-000000000001";
const FONT = "c0c0c0c0-0000-4000-8000-000000000002";
const SCRIPT = "c0c0c0c0-0000-4000-8000-000000000003";
const NEW = "c0c0c0c0-0000-4000-8000-000000000009";
const UPLOAD = "d0d0d0d0-0000-4000-8000-000000000001";
/** SHA-256 of "hello". */
const HELLO_SHA256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
const ALIASES = `/projects/${PROJECT}/asset-aliases`;
const TICKET = jsonResponse({
  uploadId: UPLOAD,
  status: "upload",
  upload: {
    url: "https://storage.test/staging",
    method: "PUT",
    headers: { "content-type": "image/png" },
    expiresAt: "2026-10-01T11:00:00.000Z",
  },
});

let stores: ProjectAssets[] = [];
afterEach(() => {
  for (const store of stores) store.stop();
  stores = [];
});

async function renderDrawer(
  setup: ReturnType<typeof fakeProjectAssets>,
  params?: object,
  project?: ProjectDocAccessor,
) {
  setup.store.start();
  stores.push(setup.store);
  const screen = await render(
    <ThemeProvider defaultTheme="light">
      <ToastProvider>
        <LeftPanelContext value={project ? ({ project } as LeftPanelValue) : null}>
          <ProjectAssetsContext value={setup.store}>
            <div style={{ width: 560 }}>
              <AssetsDrawer params={params} placement="drawer" mode="classic" close={() => {}} />
            </div>
          </ProjectAssetsContext>
        </LeftPanelContext>
      </ToastProvider>
    </ThemeProvider>,
  );
  return { ...setup, screen };
}

const sent = (calls: FakeCall[], method: string, url: string) =>
  calls.filter((call) => call.method === method && call.url === url).map((call) => call.body);

const hello = (name = "hero.png", type = "image/png") => new File(["hello"], name, { type });

describe("AssetsDrawer", () => {
  it("renders a text style with the WOFF2 file uploaded through the drawer", async () => {
    const { project } = tokenFixture();
    const bytes = await (await fetch(fontUrl)).blob();
    const file = new File([bytes], "Specimen.woff2", { type: "font/woff2" });
    let stored: Blob | undefined;
    const fake = fakeProjectAssets({
      put: (_url, _headers, body) => {
        stored = body;
        return Promise.resolve();
      },
      routes: {
        "POST /assets/upload-requests": TICKET,
        "POST /assets/confirm": jsonResponse(
          assetFixture({ id: FONT, kind: "font", mime: file.type, name: file.name }),
        ),
      },
    });
    const { screen } = await renderDrawer(fake, undefined, project);
    await userEvent.upload(screen.getByTestId("assets-file"), file);
    await expect.element(screen.getByRole("listitem").getByText(file.name)).toBeVisible();
    createTextStyle(
      project,
      {
        name: "Heading",
        fontFamily: "Specimen",
        fontWeight: 400,
        fontSize: 24,
        lineHeight: 30,
        letterSpacing: 0,
      },
      "user",
    );
    const url = URL.createObjectURL(stored!);
    function Preview() {
      const { css } = useTokenSheet(project);
      return (
        <iframe
          title="Specimen"
          srcDoc={composeFrameDocument({
            mode: "export",
            tokensCss: css,
            source: { html: '<p class="ts-heading">Sample</p>', css: "", managedCss: "", js: "" },
            resolveAsset: (ref) => (ref.kind === "id" && ref.id === FONT ? url : undefined),
          })}
        />
      );
    }
    try {
      const preview = await render(<Preview />);
      const iframe = preview.container.querySelector("iframe")!;
      await expect
        .poll(() => iframe.contentDocument?.querySelector("p")?.className)
        .toBe("ts-heading");
      const doc = iframe.contentDocument!;
      expect(iframe.contentWindow!.getComputedStyle(doc.querySelector("p")!).fontFamily).toBe(
        "Specimen",
      );
      expect(await doc.fonts.load("24px Specimen")).toHaveLength(1);
      expect(doc.fonts.check("24px Specimen")).toBe(true);
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  it("creates and renames a set, bulk uploads SVGs, then removes an icon and the set", async () => {
    const { project } = tokenFixture();
    const svg = (name: string) =>
      new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], name, { type: "image/svg+xml" });
    const fake = fakeProjectAssets({
      routes: {
        "POST /assets/upload-requests": TICKET,
        "POST /assets/confirm": () =>
          jsonResponse(
            assetFixture({
              id: crypto.randomUUID(),
              mime: "image/svg+xml",
              kind: "icon",
              name: "icon.svg",
            }),
          ),
      },
    });
    const { screen, calls } = await renderDrawer(fake, undefined, project);
    await screen.getByRole("button", { name: /Icon sets/ }).click();
    await screen.getByRole("textbox", { name: "Set name" }).fill("ui");
    await screen.getByRole("button", { name: "Create set" }).click();
    const entry = screen.getByRole("heading", { name: "ui", exact: true });
    await expect.element(entry).toBeVisible();
    const detail = entry.element().closest("section")!;
    const fields = detail.querySelectorAll("input");
    await userEvent.upload(fields[1]!, [svg("arrow-right.svg"), svg("home.svg")]);
    await expect.element(screen.getByRole("button", { name: "Remove home" })).toBeVisible();
    expect(sent(calls, "POST", "/assets/upload-requests")).toMatchObject([
      { kind: "icon" },
      { kind: "icon" },
    ]);
    await userEvent.fill(fields[0]!, "navigation");
    await screen.getByRole("button", { name: "Rename", exact: true }).click();
    await expect.element(screen.getByRole("heading", { name: "navigation" })).toBeVisible();
    await screen.getByRole("button", { name: "Remove home" }).click();
    const records = project.library.record("iconSets")!;
    expect(Object.keys(records.get(records.ids()[0]!)!.icons)).toEqual(["arrow-right"]);
    await screen.getByRole("button", { name: "Delete set" }).click();
    expect(records.size).toBe(0);
  });

  it("uploads a file: hashes it, requests an upload, PUTs it and confirms, then lists it", async () => {
    const created = assetFixture({ id: NEW, name: "hero.png", size: 5, sha256: HELLO_SHA256 });
    const { screen, calls, puts } = await renderDrawer(
      fakeProjectAssets({
        routes: {
          "POST /assets/upload-requests": jsonResponse({
            uploadId: UPLOAD,
            status: "upload",
            upload: {
              url: "https://storage.test/staging",
              method: "PUT",
              headers: { "content-type": "image/png" },
              expiresAt: "2026-10-01T11:00:00.000Z",
            },
          }),
          "POST /assets/confirm": jsonResponse(created, { status: 201 }),
        },
      }),
    );
    await expect.element(screen.getByText("No assets yet")).toBeVisible();

    await userEvent.upload(screen.getByTestId("assets-file"), hello());
    await expect.element(screen.getByRole("listitem").getByText("hero.png")).toBeVisible();

    expect(sent(calls, "POST", "/assets/upload-requests")).toEqual([
      {
        projectId: PROJECT,
        name: "hero.png",
        mime: "image/png",
        size: 5,
        sha256: HELLO_SHA256,
        kind: "image",
      },
    ]);
    expect(puts).toMatchObject([
      { url: "https://storage.test/staging", headers: { "content-type": "image/png" }, size: 5 },
    ]);
    expect(sent(calls, "POST", "/assets/confirm")).toEqual([{ uploadId: UPLOAD }]);
    await expect.element(screen.getByText("Already in your workspace.")).not.toBeInTheDocument();
  });

  it("skips the PUT when the workspace already stores the same bytes", async () => {
    const reused = assetFixture({ id: NEW, name: "logo.svg", mime: "image/svg+xml", size: 5 });
    const { screen, calls, puts } = await renderDrawer(
      fakeProjectAssets({
        routes: {
          "POST /assets/upload-requests": jsonResponse({ uploadId: UPLOAD, status: "exists" }),
          "POST /assets/confirm": jsonResponse(reused, { status: 201 }),
        },
      }),
    );
    await expect.element(screen.getByText("No assets yet")).toBeVisible();

    await userEvent.upload(screen.getByTestId("assets-file"), hello("logo.svg", ""));
    await expect.element(screen.getByText("Already in your workspace.")).toBeVisible();
    await expect.element(screen.getByRole("listitem").getByText("logo.svg")).toBeVisible();
    expect(sent(calls, "POST", "/assets/upload-requests")).toMatchObject([
      { mime: "image/svg+xml", kind: "image", sha256: HELLO_SHA256 },
    ]);
    expect(puts).toEqual([]);
    expect(sent(calls, "POST", "/assets/confirm")).toEqual([{ uploadId: UPLOAD }]);
  });

  it("refuses types assets cannot have and shows refused uploads", async () => {
    const { screen, calls } = await renderDrawer(
      fakeProjectAssets({
        routes: { "POST /assets/upload-requests": errorResponse(400, "validation") },
      }),
    );
    await expect.element(screen.getByText("No assets yet")).toBeVisible();

    await userEvent.upload(screen.getByTestId("assets-file"), hello("notes.txt", "text/plain"));
    await expect.element(screen.getByText("This type of file cannot be an asset.")).toBeVisible();
    expect(sent(calls, "POST", "/assets/upload-requests")).toEqual([]);

    await userEvent.upload(screen.getByTestId("assets-file"), hello("big.png"));
    await expect
      .element(screen.getByText("Some of the information you entered isn't valid."))
      .toBeVisible();
    await screen.getByRole("button", { name: "Dismiss" }).first().click();
    await expect
      .element(screen.getByText("This type of file cannot be an asset."))
      .not.toBeInTheDocument();
  });

  it("shows the size limits and refuses a file past its kind's limit before reading it", async () => {
    const { screen, calls } = await renderDrawer(
      fakeProjectAssets({ limits: { ...LIMITS, image: 4 } }),
    );
    await expect.element(screen.getByText(/^Up to: images 4 byte/)).toBeVisible();
    await expect.element(screen.getByText(/videos 100 MB/)).toBeVisible();

    await userEvent.upload(screen.getByTestId("assets-file"), hello());
    await expect
      .element(screen.getByText("Too large: files of this type can be up to 4 byte."))
      .toBeVisible();
    expect(sent(calls, "POST", "/assets/upload-requests")).toEqual([]);
  });

  it("cancels an upload while its bytes are sent", async () => {
    const { screen, calls, puts } = await renderDrawer(
      fakeProjectAssets({
        routes: { "POST /assets/upload-requests": TICKET },
        // Never finishes on its own: only the cancellation ends it.
        put: (_url, _headers, _file, onProgress, signal) =>
          new Promise((_resolve, reject) => {
            onProgress(0.3);
            signal?.addEventListener("abort", () => {
              reject(new DOMException("cancelled", "AbortError"));
            });
          }),
      }),
    );
    await expect.element(screen.getByText("No assets yet")).toBeVisible();

    await userEvent.upload(screen.getByTestId("assets-file"), hello());
    await expect.element(screen.getByText("Uploading to storage")).toBeVisible();
    await expect
      .element(screen.getByRole("progressbar", { name: "Uploading to storage" }))
      .toHaveAttribute("aria-valuenow", "30");
    await screen.getByRole("button", { name: "Cancel upload" }).click();
    await expect.element(screen.getByRole("status", { name: "hero.png" })).not.toBeInTheDocument();
    expect(puts[0]?.signal?.aborted).toBe(true);
    expect(sent(calls, "POST", "/assets/confirm")).toEqual([]);
  });

  it("reports a failed PUT and does not confirm", async () => {
    const { screen, calls } = await renderDrawer(
      fakeProjectAssets({
        routes: { "POST /assets/upload-requests": TICKET },
        put: () => Promise.reject(new Error("Upload failed with status 403")),
      }),
    );
    await expect.element(screen.getByText("No assets yet")).toBeVisible();
    await userEvent.upload(screen.getByTestId("assets-file"), hello());
    await expect
      .element(
        screen.getByText("We couldn't reach the server. Check your connection and try again."),
      )
      .toBeVisible();
    expect(sent(calls, "POST", "/assets/confirm")).toEqual([]);
    await screen.getByRole("button", { name: "Dismiss" }).click();
    await expect.element(screen.getByRole("status", { name: "hero.png" })).not.toBeInTheDocument();
  });

  it("explains a file whose content does not match its type", async () => {
    const { screen } = await renderDrawer(
      fakeProjectAssets({
        routes: {
          "POST /assets/upload-requests": TICKET,
          "POST /assets/confirm": jsonResponse(
            {
              error: {
                code: "validation",
                message: "The file content is not allowed",
                details: { issues: [{ path: ["mime"], code: "custom", message: "no" }] },
              },
            },
            { status: 400 },
          ),
        },
      }),
    );
    await expect.element(screen.getByText("No assets yet")).toBeVisible();
    await userEvent.upload(screen.getByTestId("assets-file"), hello());
    await expect
      .element(
        screen.getByText(
          "The content does not match the file type, or its type could not be recognised.",
        ),
      )
      .toBeVisible();
  });

  it("follows a pending SVG until it is ready", async () => {
    const pending = assetFixture({
      id: NEW,
      name: "logo.svg",
      mime: "image/svg+xml",
      status: "pending",
    });
    let status = "pending";
    let listed: unknown[] = [];
    const { screen, calls } = await renderDrawer(
      fakeProjectAssets({
        routes: {
          "GET /assets": () => jsonResponse(listed),
          "POST /assets/upload-requests": TICKET,
          "POST /assets/confirm": () => {
            listed = [pending];
            return jsonResponse(pending, { status: 201 });
          },
          "POST /assets/statuses": () => jsonResponse([{ id: NEW, status }]),
        },
      }),
    );
    await expect.element(screen.getByText("No assets yet")).toBeVisible();
    await userEvent.upload(screen.getByTestId("assets-file"), hello("logo.svg", "image/svg+xml"));
    await expect.element(screen.getByText("Checking the file")).toBeVisible();
    await expect.element(screen.getByText("Processing")).toBeVisible();

    listed = [{ ...pending, status: "ready" }];
    status = "ready";
    await expect.element(screen.getByText("Ready")).toBeVisible();
    await expect.element(screen.getByText("Processing")).not.toBeInTheDocument();
    expect(sent(calls, "POST", "/assets/statuses")).toContainEqual({ ids: [NEW] });
  });

  it("shows why a pending SVG was rejected after the upload", async () => {
    const pending = assetFixture({
      id: NEW,
      name: "logo.svg",
      mime: "image/svg+xml",
      status: "pending",
    });
    let status = "pending";
    let listed: unknown[] = [];
    const { screen } = await renderDrawer(
      fakeProjectAssets({
        routes: {
          "GET /assets": () => jsonResponse(listed),
          "POST /assets/upload-requests": TICKET,
          "POST /assets/confirm": () => {
            listed = [pending];
            return jsonResponse(pending, { status: 201 });
          },
          "POST /assets/statuses": () => jsonResponse([{ id: NEW, status }]),
        },
      }),
    );
    await expect.element(screen.getByText("No assets yet")).toBeVisible();
    await userEvent.upload(screen.getByTestId("assets-file"), hello("logo.svg", "image/svg+xml"));
    await expect.element(screen.getByText("Checking the file")).toBeVisible();

    // Rejected: the list leaves it out, the upload row says why.
    listed = [];
    status = "rejected";
    await expect
      .element(screen.getByText("Refused by the safety checks: this SVG could not be sanitized."))
      .toBeVisible();
    await expect.element(screen.getByRole("listitem")).not.toBeInTheDocument();
  });

  it("filters by kind and finds assets by name or alias", async () => {
    const { screen } = await renderDrawer(
      fakeProjectAssets({
        assets: [
          assetFixture({ id: HERO, name: "moodboard.jpg", mime: "image/jpeg" }),
          assetFixture({ id: FONT, name: "Fraunces.woff2", kind: "font", mime: "font/woff2" }),
          assetFixture({ id: SCRIPT, name: "widgets.js", kind: "script", mime: "text/javascript" }),
        ],
        aliases: [{ alias: "logo", assetId: HERO }],
      }),
    );
    const items = screen.getByRole("listitem");
    await expect.poll(() => items.elements().length).toBe(3);

    await screen.getByRole("button", { name: "Fonts 1" }).click();
    await expect
      .poll(() => items.elements().map((item) => item.textContent))
      .toEqual([expect.stringContaining("Fraunces.woff2")]);
    await screen.getByRole("button", { name: "Scripts & styles 1" }).click();
    await expect.poll(() => items.elements().length).toBe(1);
    await expect.element(items.getByText("widgets.js")).toBeVisible();

    await screen.getByRole("button", { name: "All 3" }).click();
    await userEvent.fill(
      screen.getByRole("searchbox", { name: "Search by name or alias" }),
      "logo",
    );
    await expect.poll(() => items.elements().length).toBe(1);
    await expect.element(items.getByText("moodboard.jpg")).toBeVisible();

    await screen.getByRole("radio", { name: "List" }).click();
    await expect.element(items.getByText("asset://@logo")).toBeVisible();
  });

  it("edits the alias in the details and replaces the file of an aliased asset", async () => {
    let aliases = [{ alias: "logo", assetId: HERO }];
    const replacement = assetFixture({ id: NEW, name: "moodboard-v2.jpg", mime: "image/jpeg" });
    const fake = fakeProjectAssets({
      assets: [assetFixture({ id: HERO, name: "moodboard.jpg", mime: "image/jpeg" })],
      routes: {
        [`GET ${ALIASES}`]: () => jsonResponse(aliases),
        [`PATCH ${ALIASES}/logo`]: () => {
          aliases = [{ alias: "brand", assetId: HERO }];
          return jsonResponse(aliases[0]);
        },
        [`PATCH ${ALIASES}/brand`]: () => {
          aliases = [{ alias: "brand", assetId: NEW }];
          return jsonResponse(aliases[0]);
        },
        "POST /assets/upload-requests": jsonResponse({ uploadId: UPLOAD, status: "exists" }),
        "POST /assets/confirm": jsonResponse(replacement, { status: 201 }),
      },
    });
    const { screen, calls } = await renderDrawer(fake, { assetId: HERO });

    await expect.element(screen.getByText("asset://@logo").first()).toBeVisible();
    const alias = screen.getByRole("textbox", { name: "Alias" });
    const save = screen.getByRole("button", { name: "Save alias" });
    await expect.element(alias).toHaveValue("logo");
    await expect.element(save).toBeDisabled();

    await userEvent.fill(alias, "has space");
    await expect
      .element(screen.getByText("Use 1 to 128 letters, digits, hyphens or underscores."))
      .toBeVisible();
    await expect.element(save).toBeDisabled();

    await userEvent.fill(alias, "brand");
    await save.click();
    await expect.element(screen.getByText("asset://@brand").first()).toBeVisible();
    expect(sent(calls, "PATCH", `${ALIASES}/logo`)).toEqual([{ alias: "brand" }]);

    await userEvent.upload(screen.getByTestId("assets-replace-file"), hello("moodboard-v2.jpg"));
    await expect.poll(() => sent(calls, "PATCH", `${ALIASES}/brand`)).toEqual([{ assetId: NEW }]);
    // The upload row goes once done; the details show the new file.
    await expect
      .element(screen.getByRole("status", { name: "moodboard-v2.jpg" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("moodboard-v2.jpg", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("asset://@brand").first()).toBeVisible();
  });

  it("shows no upload controls to viewers", async () => {
    const { screen } = await renderDrawer(
      fakeProjectAssets({ assets: [assetFixture({ id: HERO })], canEdit: false }),
    );
    await expect.element(screen.getByRole("listitem").getByText("hero.png")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Upload" })).not.toBeInTheDocument();
    await expect.element(screen.getByText("Drop files to upload")).not.toBeInTheDocument();
  });
});

describe("AssetsTab", () => {
  it("summarizes the assets by kind", async () => {
    const setup = fakeProjectAssets({
      assets: [
        assetFixture({ id: HERO, name: "moodboard.jpg" }),
        assetFixture({ id: FONT, name: "Fraunces.woff2", kind: "font", mime: "font/woff2" }),
      ],
    });
    setup.store.start();
    stores.push(setup.store);
    const screen = await render(
      <ThemeProvider defaultTheme="light">
        <ToastProvider>
          <ProjectAssetsContext value={setup.store}>
            <div style={{ width: 260 }}>
              <AssetsTab />
            </div>
          </ProjectAssetsContext>
        </ToastProvider>
      </ThemeProvider>,
    );
    await expect.element(screen.getByRole("region", { name: "Images" })).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Fonts" }).getByText("Fraunces.woff2"))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Manage assets" })).toBeVisible();
  });
});
