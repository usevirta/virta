import { addBoard, BoardId, Vid } from "@virta/schema";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { createRef, useState } from "react";
import { expect, inject, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createCameraStore } from "../../canvas/camera";
import { CameraContext } from "../../canvas/camera-hooks";
import {
  FRAME,
  inlineRuntimeDocument,
  renderFrame,
  SOURCE,
} from "../../canvas/frame/frame-test-utils";
import { createPrototypeStore, PrototypeContext } from "../../canvas/prototype/prototype-store";
import { CommentFrames, type ThreadSummary } from "./CommentMode";
import { CommentPins, type CommentPinActions, type PinDetail } from "./CommentPins";
import type { FrameEnv } from "../../canvas/frame/frame-env";
import type { CommentPick } from "../../canvas/frame/FrameHost";

const runtime = vi.hoisted(() => ({ code: "" }));
vi.mock("../../canvas/frame/frame-env", () => {
  const env: FrameEnv = { compose: (input) => inlineRuntimeDocument(runtime.code, input) };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});
runtime.code = inject("runtimeBundle");

it("picks without dispatching a click and moves the pin after frame layout changes", async () => {
  const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
  camera.setViewport({ width: 1000, height: 800 });
  const store = createPrototypeStore();
  const vid = Vid.parse("button01");
  const thread: ThreadSummary = {
    id: crypto.randomUUID(),
    creatorName: "Ada",
    authorKind: "user",
    count: 2,
    status: "open",
    unread: true,
    anchor: {
      kind: "element",
      frameId: FRAME,
      boardId: BOARD,
      vid,
      rx: 0.5,
      ry: 0.5,
      fallback: { x: 20, y: 30 },
    },
  };
  const context = {
    active: true,
    pickers: new Map<string, CommentPick>(),
    tracked: new Set([FRAME]),
  };
  const renderThread = vi.fn((_detail: PinDetail) => null);
  const { collab, write, screen } = await renderFrame({}, (project, nodes) => (
    <CameraContext value={camera}>
      <CommentFrames value={context}>
        <PrototypeContext value={store}>{nodes}</PrototypeContext>
      </CommentFrames>
      <CommentPins
        project={project}
        boardId={BOARD}
        store={store}
        mode={{
          context,
          showResolved: false,
          setShowResolved: vi.fn(),
          threads: [thread],
          path: "",
          reload: vi.fn(),
          error: null,
        }}
        renderThread={renderThread}
        writable
      />
    </CameraContext>
  ));
  await expect.poll(() => collab.subdoc(SOURCE)).toBeDefined();
  const html = (y: number) =>
    `<button data-vid="${vid}" style="display:block;width:100px;height:40px;margin-top:${y}px">Open</button>`;
  write({
    html: html(20),
    js: 'document.addEventListener("click",()=>document.querySelector("button").remove())',
  });
  const top = () => document.querySelector<HTMLElement>(".cm-pin")?.style.top;
  await expect.poll(top).toBe("100px");
  await page
    .getByRole("button", { name: "New comment", exact: true })
    .click({ position: { x: 60, y: 90 } });
  await expect.poll(() => renderThread.mock.calls.length).toBeGreaterThan(0);
  expect(renderThread.mock.calls[0]?.[0].anchor).toMatchObject({
    kind: "element",
    vid,
    frameId: FRAME,
  });
  expect(await context.pickers.get(FRAME)?.({ x: 20, y: 30 })).toMatchObject({ vid });
  write({ html: html(120) });
  await expect.poll(top).toBe("200px");
  await screen.unmount();
});

it("opens a resolved pin on a newly mounted board without changing the resolved filter", async () => {
  const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
  camera.setViewport({ width: 1000, height: 800 });
  const thread: ThreadSummary = {
    id: crypto.randomUUID(),
    creatorName: "Ada",
    authorKind: "user",
    count: 1,
    status: "resolved",
    unread: false,
    anchor: { kind: "board", boardId: BOARD, x: 2500, y: -800 },
  };
  const renderThread = vi.fn((_detail: PinDetail) => null);
  const { screen } = await renderFrame({}, (project) => (
    <CameraContext value={camera}>
      <CommentPins
        project={project}
        boardId={BOARD}
        store={createPrototypeStore()}
        jump={thread}
        writable={false}
        renderThread={renderThread}
        mode={{
          context: { active: false, pickers: new Map(), tracked: new Set() },
          showResolved: false,
          setShowResolved: vi.fn(),
          threads: [thread],
          path: "",
          reload: vi.fn(),
          error: null,
        }}
      />
    </CameraContext>
  ));
  await expect.poll(() => renderThread.mock.calls[0]?.[0].thread?.id).toBe(thread.id);
  expect(camera.getSnapshot()).toEqual({ zoom: 1, x: -2000, y: 1200 });
  await screen.unmount();
});

it("waits for the destination frame measurement when jumping across boards", async () => {
  const node = frame("frame0000001", { x: 2000, y: 1000 });
  const project = projectWith([node]);
  const source = BoardId.parse("board0000002");
  addBoard(
    project,
    { id: source, name: "Source", order: 1, nodes: {}, flows: {}, startingPoints: {} },
    "system",
  );
  const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
  camera.setViewport({ width: 1000, height: 800 });
  const store = createPrototypeStore();
  const vid = Vid.parse("button01");
  const thread: ThreadSummary = {
    id: crypto.randomUUID(),
    creatorName: "Ada",
    authorKind: "user",
    count: 1,
    status: "open",
    unread: false,
    anchor: {
      kind: "element",
      boardId: BOARD,
      frameId: node.id,
      vid,
      rx: 0.5,
      ry: 0.5,
      fallback: { x: 0, y: 0 },
    },
  };
  const onJump = vi.fn();
  const renderThread = vi.fn((_detail: PinDetail) => null);
  const pins = (boardId: BoardId) => (
    <CameraContext value={camera}>
      <CommentPins
        key={boardId}
        project={project}
        boardId={boardId}
        store={store}
        jump={thread}
        onJump={onJump}
        writable={false}
        renderThread={renderThread}
        mode={{
          context: { active: false, pickers: new Map(), tracked: new Set([node.id]) },
          showResolved: false,
          setShowResolved: vi.fn(),
          threads: [thread],
          path: "",
          reload: vi.fn(),
          error: null,
        }}
      />
    </CameraContext>
  );
  const screen = await render(pins(source));
  await screen.rerender(pins(BOARD));
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  expect(onJump).not.toHaveBeenCalled();
  expect(renderThread).not.toHaveBeenCalled();
  store.reportRects(node.id, { [vid]: [{ x: 100, y: 80, width: 60, height: 40 }] });
  await expect.poll(() => renderThread.mock.calls[0]?.[0].thread?.id).toBe(thread.id);
  expect(camera.getSnapshot()).toEqual({ zoom: 1, x: -1630, y: -700 });
  expect(onJump).toHaveBeenCalledExactlyOnceWith(null);
  await screen.unmount();
});

it("opens a board draft and toggles resolved pins outside comment mode", async () => {
  const actions = createRef<CommentPinActions>();
  const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
  const renderThread = vi.fn((_detail: PinDetail) => null);
  const thread: ThreadSummary = {
    id: crypto.randomUUID(),
    creatorName: "Ada",
    authorKind: "user",
    count: 1,
    status: "resolved",
    unread: false,
    anchor: { kind: "board", boardId: BOARD, x: 100, y: 100 },
  };
  function Pins() {
    const [showResolved, setShowResolved] = useState(false);
    return (
      <CameraContext value={camera}>
        <CommentPins
          actions={actions}
          project={projectWith([])}
          boardId={BOARD}
          store={createPrototypeStore()}
          writable
          renderThread={renderThread}
          mode={{
            context: { active: false, pickers: new Map(), tracked: new Set() },
            showResolved,
            setShowResolved,
            threads: [thread],
            path: "",
            reload: vi.fn(),
            error: null,
          }}
        />
      </CameraContext>
    );
  }
  const screen = await render(<Pins />);
  expect(document.querySelector(".cm-marker")).toBeNull();
  actions.current?.toggleResolved();
  await expect.poll(() => document.querySelector(".cm-marker")).toBeTruthy();
  actions.current?.createAt({ x: 230, y: 75 });
  await expect
    .poll(() => renderThread.mock.calls[0]?.[0].anchor)
    .toEqual({ kind: "board", boardId: BOARD, x: 230, y: 75 });
  await screen.unmount();
});
