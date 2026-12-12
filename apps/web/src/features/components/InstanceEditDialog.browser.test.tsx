import { deriveVid } from "@virta/components";
import {
  ComponentId,
  componentSourceDocId,
  createComponent,
  DocId,
  forkTag,
  readComponents,
} from "@virta/schema";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { sourceUndo } from "../../editor/code/source-undo";
import {
  FRAME,
  GRANT,
  LOCK_PATH,
  renderDesignTab,
} from "../../panels/right/design/design-test-utils";
import { jsonResponse } from "../../test/fake-fetch";

const PROJECT_DOC = DocId.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
const BUTTON = ComponentId.parse("comp00000001");
const MASTER = componentSourceDocId(PROJECT_DOC, BUTTON);
const PROJECT_PATH = LOCK_PATH.slice(0, LOCK_PATH.indexOf("/locks/"));
const MASTER_LOCK = `${PROJECT_PATH}/locks/${MASTER}`;
const TEMPLATE =
  '<button class="btn" data-vid="r0000001"><b data-vid="r0000002">Label</b><slot></slot></button>';
const HTML =
  '<main data-vid="mc8r3t2n"><v-button data-vid="ck9p2vte">Go</v-button>' +
  '<v-button data-vid="other001">Two</v-button></main>';
const PART = deriveVid("ck9p2vte", "r0000002");
const RECT = { x: 0, y: 0, width: 300, height: 40 };

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

type SetupOptions = {
  role?: "editor" | "viewer";
  /** Someone else holds the master's lock. */
  masterHeld?: boolean;
  /** Holds the answer to releasing the master's lock until it resolves. */
  releaseGate?: Promise<void>;
  /** Runs while the API creates a copy's source, before the client goes on. */
  onCreate?: () => void;
};

const MASTER_HELD = () =>
  jsonResponse(
    {
      error: {
        code: "locked",
        message: "Locked",
        details: { holder: "Maya", since: "2026-10-07T09:00:00.000Z" },
      },
    },
    { status: 423 },
  );

async function setup({
  role = "editor",
  masterHeld = false,
  releaseGate,
  onCreate,
}: SetupOptions = {}) {
  const tab = await renderDesignTab(
    {
      [`POST ${LOCK_PATH}`]: () => jsonResponse(GRANT),
      [`POST ${MASTER_LOCK}`]: () => (masterHeld ? MASTER_HELD() : jsonResponse(GRANT)),
      [`POST ${MASTER_LOCK}/requests`]: () =>
        jsonResponse({
          holder: {
            actorId: "22222222-2222-4222-8222-222222222222",
            actorKind: "user",
            actorName: "Maya",
            since: "2026-10-07T09:00:00.000Z",
          },
        }),
      [`POST ${MASTER_LOCK}/heartbeat`]: () => jsonResponse(GRANT),
      [`DELETE ${MASTER_LOCK}`]: async () => {
        await releaseGate;
        return jsonResponse({ released: true });
      },
      [`GET ${PROJECT_PATH}/components/${BUTTON}/instances`]: () => jsonResponse({ instances: 2 }),
      [`POST ${PROJECT_PATH}/components`]: (call) => {
        onCreate?.();
        return jsonResponse(
          {
            sourceDocId: componentSourceDocId(
              PROJECT_DOC,
              ComponentId.parse((call.body as { componentId: string }).componentId),
            ),
          },
          { status: 201 },
        );
      },
    },
    { projectDocId: PROJECT_DOC, role },
  );
  cleanup = () => tab.locks.stop();
  tab.project.library.y.set("prefix", "v");
  createComponent(
    tab.project,
    { id: BUTTON, tag: "v-button", name: "Button", slots: [{ name: "" }] },
    {},
    "user",
  );
  await tab.edit();
  tab.source().getText("html").insert(0, HTML);
  const html = () => tab.source().getText("html").toJSON();
  const master = () => tab.collab.subdoc(MASTER)!.getText("template").toJSON();
  /** Selects the element inside the instance, once the master's template reached the page. */
  const selectPart = async () => {
    tab.modes.selectElement(FRAME, { vid: "ck9p2vte", tag: "v-button", rect: RECT });
    await expect.poll(() => tab.collab.subdoc(MASTER) !== undefined).toBe(true);
    const template = tab.collab.subdoc(MASTER)!.getText("template");
    if (template.length === 0) template.insert(0, TEMPLATE);
    tab.modes.selectElement(FRAME, { vid: PART, tag: "b", rect: RECT });
    await expect.element(tab.screen.getByText(/^Part of <v-button>/)).toBeVisible();
    if (role === "editor")
      await expect.element(tab.screen.getByText("Locked by you")).toBeVisible();
  };
  /** Changes the part's text in the Content panel: the edit is held. */
  const editText = async (text: string) => {
    const field = tab.screen.getByRole("textbox", { name: "Text" });
    await expect.element(field).toHaveValue("Label");
    await userEvent.fill(field, text);
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .element(tab.screen.getByRole("dialog", { name: "Edit component from instance" }))
      .toBeVisible();
  };
  return { ...tab, html, master, selectPart, editText };
}

describe("InstanceEditDialog", () => {
  it("holds an edit inside an instance until a choice is made; cancel writes nothing", async () => {
    const { screen, html, master, selectPart, editText } = await setup();
    await selectPart();
    await editText("Pay");
    expect(html()).toBe(HTML);
    expect(master()).toBe(TEMPLATE);
    await screen.getByRole("button", { name: "Cancel" }).click();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    expect(html()).toBe(HTML);
    expect(master()).toBe(TEMPLATE);
  });

  it("gets the master's lock again when the dialog is cancelled and reopened at once", async () => {
    let open = () => undefined as void;
    const releaseGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { screen, calls, selectPart, editText } = await setup({ releaseGate });
    await selectPart();
    await editText("Pay");
    await screen.getByRole("button", { name: "Cancel" }).click();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await editText("Pay");
    const locks = () =>
      calls
        .filter((call) => call.url === MASTER_LOCK)
        .map((call) => call.method)
        .join(" ");
    // The second take waits for the release of the first, so it cannot be undone by it.
    expect(locks()).toBe("POST DELETE");
    open();
    const confirm = screen.getByRole("button", { name: "Apply to component" });
    await expect.element(confirm).toBeEnabled();
    expect(locks()).toBe("POST DELETE POST");
  });

  it("applies the edit to the master under its lock, showing the instances it reaches", async () => {
    const { screen, html, master, selectPart, editText } = await setup();
    await selectPart();
    await editText("Pay");
    await expect.element(screen.getByText("instances in this project update")).toBeVisible();
    await expect.element(screen.getByText("2", { exact: true })).toBeVisible();
    const confirm = screen.getByRole("button", { name: "Apply to component" });
    await expect.element(confirm).toBeEnabled();
    await confirm.click();
    await expect.poll(master).toBe(TEMPLATE.replace(">Label<", ">Pay<"));
    expect(html()).toBe(HTML);
  });

  it("creates a new component with the change and swaps only this instance", async () => {
    const { screen, html, master, selectPart, editText, calls, project } = await setup();
    await selectPart();
    await editText("Pay");
    await screen.getByRole("radio", { name: /Create new component/ }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "New tag" }))
      .toHaveValue("v-button-copy");
    await screen.getByRole("button", { name: "Create v-button-copy" }).click();
    await expect
      .poll(html)
      .toBe(
        '<main data-vid="mc8r3t2n"><v-button-copy data-vid="ck9p2vte">Go</v-button-copy>' +
          '<v-button data-vid="other001">Two</v-button></main>',
      );
    const created = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/components"),
    );
    // The new component gets fresh part vids so its CSS cannot restyle the master's instances.
    const template = (created?.body as { source: { template: string } }).source.template;
    expect(template.replace(/data-vid="[^"]+"/g, 'data-vid=""')).toBe(
      TEMPLATE.replace(">Label<", ">Pay<").replace(/data-vid="[^"]+"/g, 'data-vid=""'),
    );
    const vids = (source: string) => [...source.matchAll(/data-vid="([^"]+)"/g)].map((m) => m[1]);
    expect(vids(template).filter((vid) => vids(TEMPLATE).includes(vid))).toEqual([]);
    expect(
      readComponents(project)
        .map((component) => component.tag)
        .sort(),
    ).toEqual(["v-button", "v-button-copy"]);
    expect(master()).toBe(TEMPLATE);
  });

  it("detaches the instance and writes the change into the detached copy", async () => {
    const { screen, html, master, selectPart, editText, source } = await setup();
    await selectPart();
    await editText("Pay");
    await screen.getByRole("radio", { name: /Detach instance/ }).click();
    await expect.element(screen.getByText("instance replaced by HTML")).toBeVisible();
    await screen.getByRole("button", { name: "Detach instance" }).click();
    await expect
      .poll(html)
      .toBe(
        `<main data-vid="mc8r3t2n"><button class="btn" data-vid="ck9p2vte"><b data-vid="${PART}">Pay</b>Go</button>` +
          '<v-button data-vid="other001">Two</v-button></main>',
      );
    expect(master()).toBe(TEMPLATE);
    // The detach and the held change are one step.
    expect(sourceUndo(source().getText("html")).undo()).toBe(true);
    expect(html()).toBe(HTML);
  });

  it("takes the copy back when the instance cannot move to it, so a retry finds its tag free", async () => {
    let stop = () => undefined as void;
    const tab = await setup({ onCreate: () => stop() });
    stop = () => tab.locks.stop();
    const { screen, html, selectPart, editText, calls, project } = tab;
    await selectPart();
    await editText("Pay");
    await screen.getByRole("radio", { name: /Create new component/ }).click();
    await screen.getByRole("button", { name: "Create v-button-copy" }).click();
    // The page lock went away while the API created the copy: nothing stays behind.
    await expect
      .element(screen.getByText("Take the page lock to edit this element."))
      .toBeVisible();
    expect(
      calls.filter((call) => call.method === "POST" && call.url.endsWith("/components")),
    ).toHaveLength(1);
    expect(readComponents(project).map((component) => component.tag)).toEqual(["v-button"]);
    expect(forkTag(project, "v-button")).toBe("v-button-copy");
    expect(html()).toBe(HTML);
  });

  it("requests control of a locked master without applying the pending edit", async () => {
    const { screen, master, calls, selectPart, editText } = await setup({ masterHeld: true });
    await selectPart();
    await editText("Pay");
    await expect.element(screen.getByText("Maya", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Apply to component" })).toBeDisabled();
    await screen.getByRole("button", { name: "Request control" }).click();
    const dialog = screen.getByRole("dialog", { name: "Request control" });
    await expect.element(dialog.getByText(/Maya is editing this component/)).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: /Force release/ }))
      .not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Send request" }).click();
    await expect.element(dialog.getByText(/Request sent to Maya/)).toBeVisible();
    expect(calls.find((call) => call.url === `${MASTER_LOCK}/requests`)?.body).toEqual({
      pageName: "Button",
    });
    expect(master()).toBe(TEMPLATE);
  });

  it("lets a viewer neither change an instance's part nor detach it", async () => {
    const { screen, html, selectPart } = await setup({ role: "viewer" });
    await selectPart();
    await expect.element(screen.getByRole("textbox", { name: "Text" })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Detach instance" })).toBeDisabled();
    expect(screen.container.querySelector("[role=dialog]")).toBeNull();
    expect(html()).toBe(HTML);
  });
});
