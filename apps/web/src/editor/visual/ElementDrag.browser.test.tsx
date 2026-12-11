import { addPage, BoardId, DocId, NodeId, PageId, projectDoc } from "@virta/schema";
import { createNode } from "@virta/schema/ops";
import { useContext } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import {
  createFrameModeStore,
  FrameModeContext,
  useFrameModeState,
} from "../../canvas/frame/frame-mode";
import { createSelectionStore } from "../../canvas/selection/selection-store";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { pageSourcesApi } from "../../doc/page-sources-api";
import { createLockApi } from "../../locks/lock-api";
import { createPageLocks } from "../../locks/page-locks";
import { PageLocksContext } from "../../locks/usePageLock";
import { LeftPanelContext } from "../../panels/left/left-context";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { ToastProvider } from "../../ui";
import { sourceUndo } from "../code/source-undo";
import { ElementDrag } from "./ElementDrag";
import type { VidRectMap } from "../../canvas/frame/FrameHost";
import type { ElementInfo } from "@virta/runtime/protocol";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
const GRANT = {
  actorId: ME,
  actorKind: "user",
  actorName: "Gabry",
  since: "2026-10-07T10:00:00.000Z",
  token: "t",
};
const PAGE = PageId.parse("page00000001");
const FRAME = NodeId.parse("frame0000001");
/** The body scale: the board zoom at which the frame is drawn. */
const ZOOM = 0.5;

const HTML =
  '<div class="row" data-vid="rw1r2r3r"><a data-vid="aa1a2a3a">A</a><a data-vid="bb1b2b3b">B</a>' +
  '<a data-vid="cc1c2c3c">C</a></div><i class="pin" data-vid="pn1p2p3p">x</i>';
const RECTS: VidRectMap = {
  rw1r2r3r: [{ x: 0, y: 0, width: 330, height: 40 }],
  aa1a2a3a: [{ x: 0, y: 0, width: 100, height: 40 }],
  bb1b2b3b: [{ x: 110, y: 0, width: 100, height: 40 }],
  cc1c2c3c: [{ x: 220, y: 0, width: 100, height: 40 }],
  pn1p2p3p: [{ x: 40, y: 100, width: 20, height: 20 }],
};

const info = (vid: string, tag: string, styles: Record<string, string>): ElementInfo => ({
  vid,
  tag,
  attributes: [],
  text: "",
  textOnly: true,
  styles,
  rect: RECTS[vid]![0]!,
  parent: { tag: "div", display: "flex", flexDirection: "row" },
});

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

function Outline() {
  const state = useFrameModeState(useContext(FrameModeContext));
  return state.element ? <ElementDrag element={state.element} rects={RECTS} /> : null;
}

const TAKEN = {
  error: {
    code: "locked",
    message: "Locked",
    details: { holder: "Maya Lin", since: "2026-10-07T10:00:00.000Z" },
  },
};
const MAYA = {
  holder: {
    actorId: "22222222-2222-4222-8222-222222222222",
    actorKind: "user",
    actorName: "Maya Lin",
    since: "2026-10-07T10:00:00.000Z",
  },
};

async function setup(
  vid: string,
  tag: string,
  styles: Record<string, string>,
  declared: Record<string, string> = {},
) {
  /** Whether another user holds the page lock: the next lock request is refused. */
  const lock = { taken: false };
  const { client } = fakeApi({
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
    [`GET ${PATH}`]: () => (lock.taken ? jsonResponse(MAYA) : jsonResponse({ holder: null })),
    [`POST ${PATH}`]: () =>
      lock.taken ? jsonResponse(TAKEN, { status: 423 }) : jsonResponse(GRANT),
    [`POST ${PATH}/heartbeat`]: jsonResponse(GRANT),
    [`DELETE ${PATH}`]: jsonResponse({ released: true }),
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 50 });
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  cleanup = () => locks.stop();
  const project = projectDoc(connection.doc);
  const boardId = BoardId.parse(project.boards.ids()[0]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Cart",
      kind: "screen",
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
    name: "Cart",
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    rotation: 0,
    locked: false,
    pageId: PAGE,
    snapshotId: null,
    viewport: { width: 400, height: 300 },
    clip: true,
  });
  const modes = createFrameModeStore();
  const screen = await render(
    <ToastProvider>
      <SubdocPoolContext value={pool}>
        <PageLocksContext value={{ locks, project }}>
          <LeftPanelContext
            value={{
              project,
              boards: [],
              boardId,
              onBoardChange: () => undefined,
              selection: createSelectionStore(),
              readOnly: false,
              pageOps: { projectId: PROJECT, role: "editor", project, api: pageSourcesApi(client) },
            }}
          >
            <FrameModeContext value={modes}>
              <div style={{ transform: `scale(${ZOOM})`, transformOrigin: "0 0", padding: 0 }}>
                <div
                  className="nd-frame__body"
                  style={{ position: "relative", width: 400, height: 300, ["--inv" as string]: 2 }}
                >
                  <Outline />
                </div>
              </div>
            </FrameModeContext>
          </LeftPanelContext>
        </PageLocksContext>
      </SubdocPoolContext>
    </ToastProvider>,
  );
  modes.enter(FRAME, "edit");
  modes.selectElement(FRAME, { vid, tag, rect: RECTS[vid]![0]! });
  modes.setInspected(FRAME, { vid, info: info(vid, tag, styles) });
  await expect.poll(() => collab.subdoc(SOURCE) !== undefined).toBe(true);
  const html = collab.subdoc(SOURCE)!.getText("html");
  html.insert(0, HTML);
  const rules = Object.entries(declared).map(([prop, value]) => `  ${prop}: ${value};\n`);
  if (rules.length > 0) {
    collab
      .subdoc(SOURCE)!
      .getText("managedCss")
      .insert(0, `.virta-${vid} {\n${rules.join("")}}\n`);
  }
  const handle = screen.getByTestId("element-drag");
  await expect.element(handle).toBeVisible();
  /** Another user takes the lock: the lock is asked for again and refused. */
  const loseLock = () => {
    lock.taken = true;
    locks.recheck(SOURCE);
  };
  const css = () => collab.subdoc(SOURCE)!.getText("managedCss").toJSON();

  /** Drags the handle by a document offset, through `points` (document pixels from its start). */
  const drag = (
    points: readonly [number, number][],
    end: "pointerup" | "pointercancel" = "pointerup",
  ) => {
    const element = handle.element();
    const box = element.getBoundingClientRect();
    const start = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const fire = (type: string, [dx, dy]: [number, number]) => {
      element.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          button: 0,
          clientX: start.x + dx * ZOOM,
          clientY: start.y + dy * ZOOM,
        }),
      );
    };
    fire("pointerdown", [0, 0]);
    for (const point of points) fire("pointermove", point);
    return {
      drop: () => {
        fire(end, points[points.length - 1] ?? [0, 0]);
      },
    };
  };
  /** Where the handle's center sits in the document, so moves can aim at document points. */
  const handleAt = () => {
    const box = handle.element().getBoundingClientRect();
    const body = document.querySelector(".nd-frame__body")!.getBoundingClientRect();
    return {
      x: (box.left + box.width / 2 - body.left) / ZOOM,
      y: (box.top + box.height / 2 - body.top) / ZOOM,
    };
  };
  return { screen, html, css, drag, handleAt, loseLock };
}

describe("ElementDrag", () => {
  it("reorders among the flex siblings on drop, keeping the vids", async () => {
    const { screen, html, drag, handleAt } = await setup("aa1a2a3a", "a", {
      position: "static",
    });
    const from = handleAt();
    // To the right half of C: after it.
    const gesture = drag([[290 - from.x, 20 - from.y]]);
    const line = screen.getByTestId("element-drop");
    await expect.element(line).toBeVisible();
    await expect.element(line).toHaveStyle({ left: "320px", top: "0px", height: "40px" });
    gesture.drop();
    expect(html.toJSON()).toBe(
      '<div class="row" data-vid="rw1r2r3r"><a data-vid="bb1b2b3b">B</a>' +
        '<a data-vid="cc1c2c3c">C</a><a data-vid="aa1a2a3a">A</a></div>' +
        '<i class="pin" data-vid="pn1p2p3p">x</i>',
    );
    await expect.element(line).not.toBeInTheDocument();
  });

  it("shows no line where the element already is, and cancels without writing", async () => {
    const { screen, html, drag, handleAt } = await setup("bb1b2b3b", "a", {
      position: "relative",
    });
    const from = handleAt();
    const stay = drag([[150 - from.x, 20 - from.y]]);
    await expect.element(screen.getByTestId("element-drop")).not.toBeInTheDocument();
    stay.drop();
    const cancelled = drag([[10 - from.x, 20 - from.y]], "pointercancel");
    await expect.element(screen.getByTestId("element-drop")).toBeVisible();
    cancelled.drop();
    expect(html.toJSON()).toContain('>A</a><a data-vid="bb1b2b3b">B</a><a');
  });

  it("writes top and left for an absolute element, by the distance dragged", async () => {
    const { screen, css, html, drag } = await setup("pn1p2p3p", "i", {
      position: "absolute",
      top: "100px",
      left: "40px",
    });
    const gesture = drag([
      [10, 10],
      [30, -20],
    ]);
    await expect.element(screen.getByTestId("element-ghost")).toBeVisible();
    gesture.drop();
    expect(css()).toBe(".virta-pn1p2p3p {\n  top: 80px;\n  left: 70px;\n}\n");
    expect(html.toJSON()).toContain('class="pin virta-pn1p2p3p"');
  });

  it("keeps the right and bottom anchor of an absolute element", async () => {
    const { css, drag } = await setup(
      "pn1p2p3p",
      "i",
      { position: "absolute", top: "100px", right: "320px", bottom: "180px", left: "40px" },
      { right: "320px", bottom: "180px" },
    );
    drag([[30, -20]]).drop();
    expect(css()).toBe(".virta-pn1p2p3p {\n  right: 290px;\n  bottom: 200px;\n}\n");
  });

  it("cancels on Escape without writing", async () => {
    const { screen, html, drag, handleAt } = await setup("aa1a2a3a", "a", {
      position: "static",
    });
    const from = handleAt();
    const gesture = drag([[290 - from.x, 20 - from.y]]);
    await expect.element(screen.getByTestId("element-drop")).toBeVisible();
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    window.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    await expect.element(screen.getByTestId("element-drop")).not.toBeInTheDocument();
    gesture.drop();
    expect(html.toJSON()).toBe(HTML);
  });

  it("drops the gesture when the lock is lost mid-drag, and shows no handle without it", async () => {
    const { screen, html, drag, handleAt, loseLock } = await setup("aa1a2a3a", "a", {
      position: "static",
    });
    const from = handleAt();
    const gesture = drag([[290 - from.x, 20 - from.y]]);
    await expect.element(screen.getByTestId("element-drop")).toBeVisible();
    loseLock();
    await expect.element(screen.getByTestId("element-drag")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("element-drop")).not.toBeInTheDocument();
    gesture.drop();
    expect(html.toJSON()).toBe(HTML);
  });

  it("undoes a reorder in one step", async () => {
    const { html, drag, handleAt } = await setup("aa1a2a3a", "a", { position: "static" });
    const from = handleAt();
    drag([[290 - from.x, 20 - from.y]]).drop();
    expect(html.toJSON()).not.toBe(HTML);
    expect(sourceUndo(html).undo()).toBe(true);
    expect(html.toJSON()).toBe(HTML);
  });
});
