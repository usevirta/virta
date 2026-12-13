import { addPage, BoardId, DocId, NodeId, PageId, projectDoc } from "@virta/schema";
import { createNode } from "@virta/schema/ops";
import { readUiPrefs } from "@virta/schema/ui-prefs";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { createFrameModeStore, FrameModeContext } from "../../canvas/frame/frame-mode";
import { createSelectionStore } from "../../canvas/selection/selection-store";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { pageSourcesApi } from "../../doc/page-sources-api";
import { AuthContext } from "../../features/auth/auth-context";
import { trackPageEdits } from "../../features/wireframe/detach-tracking";
import { createLockApi } from "../../locks/lock-api";
import { createPageLocks } from "../../locks/page-locks";
import { PageLocksContext } from "../../locks/usePageLock";
import { LeftPanelContext } from "../../panels/left/left-context";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { fakeApi, jsonResponse, type FakeResponse } from "../../test/fake-fetch";
import { ThemeProvider, ToastProvider, useTheme } from "../../ui";
import { CodePanel } from "./CodePanel";
import { monaco } from "./monaco-setup";
import type { User } from "../../features/auth/auth-schemas";
import type { ReactNode } from "react";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
const SINCE = "2026-10-07T10:00:00.000Z";
const GRANT = { actorId: ME, actorKind: "user", actorName: "Gabry", since: SINCE, token: "t" };
const PAGE = PageId.parse("page00000001");
const FRAME = NodeId.parse("frame0000001");

const USER: User = {
  id: ME,
  email: "gabry@example.com",
  name: "Gabry",
  locale: null,
  avatarAssetId: null,
  uiPrefs: readUiPrefs(null),
};

function ThemeSwitch() {
  const { setTheme } = useTheme();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setTheme("dark");
        }}
      >
        dark
      </button>
      <button
        type="button"
        onClick={() => {
          setTheme("light");
        }}
      >
        light
      </button>
    </>
  );
}

async function setup(
  lockRoutes: Record<string, FakeResponse>,
  kind: "screen" | "email" = "screen",
) {
  const { client, calls } = fakeApi({
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
    [`DELETE ${PATH}`]: jsonResponse({ released: true }),
    [`POST ${PATH}/heartbeat`]: jsonResponse(GRANT),
    ...lockRoutes,
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();

  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  const project = projectDoc(connection.doc);
  const pool = createSubdocPool(trackPageEdits(project, connection.openSubdoc), { graceMs: 50 });
  const boardId = BoardId.parse(project.boards.ids()[0]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Pricing",
      kind,
      sourceDocId: DocId.parse(SOURCE),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      deterministic: false,
    },
    "user",
  );
  createNode(project, boardId, {
    id: FRAME,
    type: "frame",
    name: "Pricing",
    x: 0,
    y: 0,
    w: 480,
    h: 320,
    rotation: 0,
    locked: false,
    pageId: PAGE,
    snapshotId: null,
    viewport: { width: 1440, height: 900 },
    clip: true,
  });
  const selection = createSelectionStore();
  selection.set([FRAME]);
  const modes = createFrameModeStore();
  const wrap = (children: ReactNode) => (
    <ThemeProvider defaultTheme="light">
      <ToastProvider>
        <AuthContext
          value={{
            state: { status: "authenticated", user: USER },
            reload: () => undefined,
            signOut: () => Promise.resolve(),
          }}
        >
          <SubdocPoolContext value={pool}>
            <PageLocksContext value={{ locks, project }}>
              <LeftPanelContext
                value={{
                  project,
                  boards: [],
                  boardId,
                  onBoardChange: () => undefined,
                  selection,
                  readOnly: false,
                  pageOps: {
                    projectId: PROJECT,
                    role: "editor",
                    project,
                    api: pageSourcesApi(client),
                  },
                }}
              >
                <ThemeSwitch />
                <FrameModeContext value={modes}>
                  <div style={{ width: 360, height: 600, display: "flex" }}>{children}</div>
                </FrameModeContext>
              </LeftPanelContext>
            </PageLocksContext>
          </SubdocPoolContext>
        </AuthContext>
      </ToastProvider>
    </ThemeProvider>
  );
  const screen = await render(
    wrap(
      <CodePanel
        params={undefined}
        placement="inspector-tab"
        mode="classic"
        close={() => undefined}
      />,
    ),
  );
  const source = () => {
    const doc = collab.subdoc(SOURCE);
    if (!doc) throw new Error("source not open");
    return doc;
  };
  return { screen, calls, collab, locks, source, modes, project };
}

const editors = () => monaco.editor.getEditors();
const readOnly = () => editors()[0]?.getOption(monaco.editor.EditorOption.readOnly);

async function focusEditor(screen: Awaited<ReturnType<typeof setup>>["screen"]) {
  await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
  await screen.getByTestId("code-editor").click();
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe("CodePanel", () => {
  it("shows the selected frame's page and types into the HTML Y.Text with the lock", async () => {
    const { screen, calls, locks, source, project } = await setup({
      [`POST ${PATH}`]: jsonResponse(GRANT),
    });
    cleanup = () => locks.stop();
    const generated = project.pages.at(PAGE)!;
    generated.set(
      "origin",
      {
        wireframeSectionId: NodeId.parse("section00001"),
        screenKey: "pricing",
        proposalId: "first",
        generatedAt: new Date().toISOString(),
        detached: false,
      },
      "system",
    );
    source().getText("html").insert(0, "<main></main>");
    await expect
      .element(screen.getByRole("tab", { name: "HTML" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("Pricing")).toBeVisible();
    // Opening and reading never takes the lock.
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    expect(calls.some((call) => call.method === "POST" && call.url === PATH)).toBe(false);
    expect(readOnly()).toBe(true);

    await focusEditor(screen);
    await expect.poll(() => readOnly()).toBe(false);
    editors()[0]?.setPosition({ lineNumber: 1, column: 7 });
    expect(generated.get("origin")?.detached).toBe(false);
    await userEvent.keyboard("hello");
    await expect.poll(() => source().getText("html").toJSON()).toBe("<main>hello</main>");
    expect(generated.get("origin")?.detached).toBe(true);
    await expect.element(screen.getByText("1 line")).toBeVisible();
  });

  it("adds vids to the typed HTML when the editor loses focus", async () => {
    const { screen, locks, source } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    source().getText("html").insert(0, '<main data-vid="mainmain"></main>');
    await focusEditor(screen);
    await expect.poll(() => readOnly()).toBe(false);
    editors()[0]?.setPosition({ lineNumber: 1, column: 27 });
    await userEvent.keyboard("<p>x</p>");
    await expect.poll(() => source().getText("html").toJSON()).toContain("<p>x</p>");
    // Typing `<` asks for HTML completions: they settle before the tab switch disposes the model.
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector(".suggest-widget.visible")).toBeNull();
    await screen.getByRole("tab", { name: "CSS" }).click();
    await expect
      .poll(() => source().getText("html").toJSON())
      .toMatch(/^<main data-vid="mainmain"><p data-vid="[0-9a-z]{8}">x<\/p>/);
    for (const editor of editors()) {
      editor.trigger("test", "hideSuggestWidget", null);
      editor.dispose();
    }
  });

  it("formats the active tab with Prettier on command, keeping every vid", async () => {
    const { screen, locks, source } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    const messy = '<main   data-vid="mainmain"><p   data-vid="pppppppp">Hi</p></main>';
    source().getText("html").insert(0, messy);
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    // The button takes the lock first when needed, then formats.
    await screen.getByRole("button", { name: "Format document" }).click();
    await expect
      .poll(() => source().getText("html").toJSON(), { timeout: 15_000 })
      .toBe('<main data-vid="mainmain"><p data-vid="pppppppp">Hi</p></main>\n');
  });

  it("keeps LF line breaks in the model so multi-line source edits land at the right offsets", async () => {
    const { locks, source } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    const html = source().getText("html");
    html.insert(0, "<main></main>");
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    const model = () => editors()[0]?.getModel();
    await expect.poll(() => model()?.getValue()).toBe("<main></main>");
    expect(model()?.getEOL()).toBe("\n");
    // One transaction with several inserts, as Format document makes.
    source().transact(() => {
      html.insert(6, "\n  <p>a</p>\n");
      html.insert(html.length, "\n");
    });
    await expect.poll(() => model()?.getValue()).toBe(html.toJSON());
  });

  it("formats with the Shift+Alt+F shortcut from inside the editor", async () => {
    const { screen, locks, source } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    await screen.getByRole("tab", { name: "CSS" }).click();
    source().getText("css").insert(0, ".a{color:red}");
    await focusEditor(screen);
    await expect.poll(() => readOnly()).toBe(false);
    await userEvent.keyboard("{Shift>}{Alt>}f{/Alt}{/Shift}");
    await expect
      .poll(() => source().getText("css").toJSON(), { timeout: 15_000 })
      .toBe(".a {\n  color: red;\n}\n");
  });

  it("never formats while typing", async () => {
    const { screen, locks, source } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    await screen.getByRole("tab", { name: "JS" }).click();
    await focusEditor(screen);
    await expect.poll(() => readOnly()).toBe(false);
    await userEvent.keyboard("let  x  =  1");
    // Longer than every pause-driven job (vid normalizer, diagnostics).
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(source().getText("js").toJSON()).toBe("let  x  =  1");
  });

  it("shows HTML parse errors without blocking typing", async () => {
    const { screen, locks, source } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    source()
      .getText("html")
      .insert(0, '<main data-vid="mainmain">\n  <div data-vid="dddddddd">\n</main>');
    await expect
      .element(screen.getByRole("button", { name: "Line 2: <div> is never closed" }))
      .toBeVisible();
    await expect
      .poll(() =>
        monaco.editor.getModelMarkers({ owner: "virta.html" }).map((m) => m.startLineNumber),
      )
      .toEqual([2]);
    await focusEditor(screen);
    await expect.poll(() => readOnly()).toBe(false);
    editors()[0]?.setPosition({ lineNumber: 3, column: 1 });
    await userEvent.keyboard("</div>");
    await expect.poll(() => source().getText("html").toJSON()).toContain("</div></main>");
    await expect.poll(() => monaco.editor.getModelMarkers({ owner: "virta.html" })).toEqual([]);
  });

  it("marks unsupported email constructs as warnings on email pages only", async () => {
    const markers = () =>
      monaco.editor
        .getModelMarkers({ owner: "virta.html" })
        .map((m) => [m.severity, m.startLineNumber, m.message]);
    const email = await setup({}, "email");
    email
      .source()
      .getText("html")
      .insert(0, '<p data-vid="pppppppp">Hi</p>\n<acme-card></acme-card>');
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    await expect
      .poll(markers)
      .toEqual([[monaco.MarkerSeverity.Warning, 2, "Email: Custom elements (acme-card)"]]);
    // Warnings are not parse errors: nothing is shown under the editor.
    await expect
      .element(email.screen.getByRole("button", { name: /^Line / }))
      .not.toBeInTheDocument();
    email.locks.stop();
    await email.screen.unmount();

    const screen = await setup({});
    cleanup = () => screen.locks.stop();
    screen.source().getText("html").insert(0, "<acme-card></acme-card>");
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(markers()).toEqual([]);
  });

  it("is read-only while someone else holds the lock", async () => {
    const locked = () =>
      jsonResponse(
        {
          error: {
            code: "locked",
            message: "Locked",
            details: { holder: "Maya Lin", since: SINCE },
          },
        },
        { status: 423 },
      );
    const { screen, locks, source } = await setup({
      [`POST ${PATH}`]: locked,
      [`GET ${PATH}`]: jsonResponse({
        holder: {
          actorId: "22222222-2222-4222-8222-222222222222",
          actorKind: "user",
          actorName: "Maya Lin",
          since: SINCE,
        },
      }),
    });
    cleanup = () => locks.stop();
    source().getText("html").insert(0, "<main></main>");
    await focusEditor(screen);
    await expect.element(screen.getByText("Read only")).toBeVisible();
    await userEvent.keyboard("hello");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readOnly()).toBe(true);
    expect(source().getText("html").toJSON()).toBe("<main></main>");
  });

  it("renders the lock holder's cursor with their name", async () => {
    const { screen, locks, collab, source } = await setup({});
    cleanup = () => locks.stop();
    const text = source().getText("html");
    text.insert(0, "<main>\n  <p>Hi</p>\n</main>");
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    // The holder's client, on its own copy of the document.
    const holderDoc = new Y.Doc();
    Y.applyUpdate(holderDoc, Y.encodeStateAsUpdate(source()));
    const holder = new Awareness(holderDoc);
    const holderText = holderDoc.getText("html");
    holder.setLocalStateField("user", { name: "Maya Lin", color: "c2" });
    const at: unknown = Y.relativePositionToJSON(
      Y.createRelativePositionFromTypeIndex(holderText, 10),
    );
    holder.setLocalStateField("selection", { anchor: at, head: at });
    const local = collab.subdocAwareness(SOURCE);
    if (!local) throw new Error("no awareness");
    applyAwarenessUpdate(local, encodeAwarenessUpdate(holder, [holder.clientID]), "remote");
    await expect.element(screen.getByText("Maya Lin")).toBeVisible();
    expect(document.querySelector(".cv-rcaret--c2")).not.toBeNull();
    holder.destroy();
  });

  it("follows the frame's selected element and selects the element under the cursor", async () => {
    const { screen, locks, source, modes } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    const rows = Array.from(
      { length: 60 },
      (_, index) => `  <p data-vid="row${String(index).padStart(5, "0")}">Row ${index}</p>`,
    );
    source()
      .getText("html")
      .insert(0, `<main data-vid="mainmain">\n${rows.join("\n")}\n</main>`);
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    const editor = () => editors()[0]!;

    // Frame → code: the cursor goes to the opening tag, out of view lines scroll in, the line is
    // highlighted and the meta shows the vid. The editor does not take the focus.
    modes.enter(FRAME, "edit");
    modes.selectElement(FRAME, {
      vid: "row00050",
      tag: "p",
      rect: { x: 0, y: 900, width: 200, height: 20 },
    });
    await expect.poll(() => editor().getPosition()).toMatchObject({ lineNumber: 52, column: 3 });
    await expect
      .poll(() =>
        editor()
          .getVisibleRanges()
          .some((range) => range.containsPosition({ lineNumber: 52, column: 1 })),
      )
      .toBe(true);
    await expect.poll(() => document.querySelectorAll(".cv-sel-line").length).toBe(1);
    await expect.element(screen.getByTestId("code-selected-vid")).toHaveTextContent("row00050");
    expect(editor().hasTextFocus()).toBe(false);

    // Code → frame: moving the cursor with the keys selects the element it lands in.
    await screen.getByTestId("code-editor").click();
    editor().setPosition({ lineNumber: 3, column: 8 });
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => modes.getSnapshot().element?.vid).toBe("row00002");
    expect(modes.getSnapshot()).toMatchObject({ frameId: FRAME, mode: "edit" });
    await expect.element(screen.getByTestId("code-selected-vid")).toHaveTextContent("row00002");

    // Leaving edit mode clears the highlight.
    modes.exit();
    await expect.poll(() => document.querySelectorAll(".cv-sel-line").length).toBe(0);
  });

  it("keeps the highlight on the element through remote edits without moving the cursor", async () => {
    const { locks, source, modes } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    const text = () => source().getText("html");
    text().insert(
      0,
      [
        '<main data-vid="mainmain">',
        '  <h1 data-vid="titl0001">Plans</h1>',
        '  <p data-vid="para0001">Pick one</p>',
        "</main>",
      ].join("\n"),
    );
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    const editor = () => editors()[0]!;
    const highlighted = () =>
      editor()
        .getModel()!
        .getAllDecorations()
        .filter((decoration) => decoration.options.className === "cv-sel-line")
        .map((decoration) => decoration.range.startLineNumber);

    modes.enter(FRAME, "edit");
    modes.selectElement(FRAME, {
      vid: "para0001",
      tag: "p",
      rect: { x: 0, y: 0, width: 1, height: 1 },
    });
    await expect.poll(highlighted).toEqual([3]);
    editor().setPosition({ lineNumber: 1, column: 1 });

    // A peer moves the paragraph above the title: the highlight follows it, the cursor stays.
    const line = '\n  <p data-vid="para0001">Pick one</p>';
    const move = (to: (html: string) => number) => {
      const html = text().toJSON();
      text().delete(html.indexOf(line), line.length);
      text().insert(to(text().toJSON()), line);
    };
    move((html) => html.indexOf("\n"));
    await expect.poll(highlighted).toEqual([2]);
    expect(editor().getPosition()).toMatchObject({ lineNumber: 1, column: 1 });

    // The peer removes it, then writes it back: the highlight comes back, the cursor stays.
    const html = text().toJSON();
    text().delete(html.indexOf(line), line.length);
    await expect.poll(highlighted).toEqual([]);
    text().insert(text().toJSON().lastIndexOf("\n"), line);
    await expect.poll(highlighted).toEqual([3]);
    expect(editor().getPosition()).toMatchObject({ lineNumber: 1, column: 1 });
    expect(modes.getSnapshot().element?.vid).toBe("para0001");
  });

  it("drops a pending frame selection once the user types", async () => {
    const { locks, source, modes } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    const text = () => source().getText("html");
    text().insert(
      0,
      '<main data-vid="mainmain">\n  <h1 data-vid="titl0001">Plans</h1>\n</main>\n\n',
    );
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    const editor = () => editors()[0]!;
    const late = (vid: string) => `\n<p data-vid="${vid}">Late</p>`;
    const rect = { x: 0, y: 0, width: 1, height: 1 };
    modes.enter(FRAME, "edit");

    // Selected before its element exists: the cursor goes there when it appears.
    modes.selectElement(FRAME, { vid: "late0001", tag: "p", rect });
    text().insert(text().length, late("late0001"));
    await expect.poll(() => editor().getPosition()?.lineNumber).toBe(6);

    // Typed meanwhile: the highlight comes when it appears, the cursor stays where the user is.
    modes.selectElement(FRAME, { vid: "late0002", tag: "p", rect });
    editor().focus();
    // Focus asks for the edit lock: keys typed before it is granted are dropped.
    await expect.poll(() => readOnly()).toBe(false);
    editor().setPosition({ lineNumber: 4, column: 1 });
    await userEvent.keyboard("x");
    await expect.poll(() => text().toJSON()).toContain("</main>\nx");
    text().insert(text().length, late("late0002"));
    await expect.poll(() => document.querySelectorAll(".cv-sel-line").length).toBe(1);
    expect(editor().getPosition()).toMatchObject({ lineNumber: 4, column: 2 });
    expect(modes.getSnapshot().element?.vid).toBe("late0002");
  });

  it("enters edit mode on the frame when the cursor picks an element from board mode", async () => {
    const { screen, locks, source, modes } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    source()
      .getText("html")
      .insert(0, '<main data-vid="mainmain">\n  <h1 data-vid="titl0001">Plans</h1>\n</main>');
    await focusEditor(screen);
    editors()[0]!.setPosition({ lineNumber: 1, column: 3 });
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .poll(() => modes.getSnapshot())
      .toMatchObject({ frameId: FRAME, mode: "edit", element: { vid: "titl0001", tag: "h1" } });
  });

  it("generates the Monaco theme from the code tokens and follows the UI theme", async () => {
    const { screen, locks } = await setup({});
    cleanup = () => locks.stop();
    await expect.poll(() => editors().length, { timeout: 15_000 }).toBe(1);
    const background = () =>
      getComputedStyle(document.querySelector(".monaco-editor-background") ?? document.body)
        .backgroundColor;
    const token = () => {
      const probe = document.createElement("div");
      probe.style.background = "var(--code-bg)";
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    };
    await expect.poll(background).toBe(token());
    const light = background();
    await screen.getByRole("button", { name: "dark" }).click();
    await expect.poll(background).not.toBe(light);
    expect(background()).toBe(token());
  });
});
