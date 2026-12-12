import { Vid } from "@virta/schema";
import { BOARD } from "@virta/schema/ops/test-utils";
import { expect, inject, it, vi } from "vitest";
import { page } from "vitest/browser";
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
import { CommentPins, type PinDetail } from "./CommentPins";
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
        mode={{ context, threads: [thread], path: "", reload: vi.fn(), error: null }}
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
