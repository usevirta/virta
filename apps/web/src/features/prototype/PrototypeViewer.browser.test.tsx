import { addPage, DocId, PageId, NodeId, SnapshotId, Vid } from "@virta/schema";
import { createFlow } from "@virta/schema/ops";
import { BOARD, frame } from "@virta/schema/ops/test-utils";
import { expect, inject, it, vi } from "vitest";
import { commands } from "vitest/browser";
import {
  FRAME,
  PAGE,
  SOURCE,
  inlineRuntimeDocument,
  renderFrames,
} from "../../canvas/frame/frame-test-utils";
import { usePageSource } from "../../collab/usePageSource";
import { PrototypeViewer } from "./PrototypeViewer";
import type { FrameEnv } from "../../canvas/frame/frame-env";

declare module "vitest/browser" {
  interface BrowserCommands {
    sampleSmartMotion: () => Promise<number[]>;
  }
}

const runtime = vi.hoisted(() => ({ code: "" }));
vi.mock("../../canvas/frame/frame-env", () => {
  const env: FrameEnv = { compose: (input) => inlineRuntimeDocument(runtime.code, input) };
  return { useFrameEnv: () => env };
});
runtime.code = inject("runtimeBundle");
const destination = NodeId.parse("frame0000002");
const snapshotId = SnapshotId.parse("snap00000001");
const frames = () => document.querySelectorAll<HTMLIFrameElement>(".pv-page iframe");

const copy = PageId.parse("page00000002");
const copySource = DocId.parse("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeef");
function PreloadCopy() {
  usePageSource(copySource);
  return null;
}

async function enter(
  animation: "instant" | "push" | "smart",
  position?: "center" | "bottom" | "right",
  dismiss = true,
) {
  const duplicate = animation === "smart";
  const pageId = duplicate ? copy : PAGE;
  const view = await renderFrames(
    [frame(FRAME), frame(destination, { snapshotId, pageId })],
    (project) => {
      if (duplicate)
        addPage(
          project,
          {
            id: copy,
            name: "Copy",
            sourceDocId: copySource,
            meta: { tags: [] },
            attachments: [],
            datasets: {},
            kind: "screen",
            deterministic: false,
          },
          "system",
        );
      project.snapshots.set(
        snapshotId,
        {
          id: snapshotId,
          pageId,
          name: "Checked",
          actions: [{ t: "check", target: { vid: "input001" }, checked: true }],
        },
        "system",
      );
      createFlow(project, BOARD, {
        from: { frameId: FRAME, vid: Vid.parse("button01") },
        to: { frameId: destination },
        animation,
        durationMs: duplicate ? 1500 : 600,
        easing: "linear",
        presentation: position ? "overlay" : "navigate",
        overlayPosition: position,
        closeOnOutsideClick: dismiss,
      });
      return (
        <>
          {duplicate && <PreloadCopy />}
          <PrototypeViewer project={project} boardId={BOARD} frame={FRAME} close={() => {}} />
        </>
      );
    },
  );
  await expect.poll(() => view.collab.subdoc(SOURCE)).toBeDefined();
  const html = '<input type="checkbox" data-vid="input001"><button data-vid="button01">Go</button>';
  if (duplicate) {
    await expect.poll(() => view.collab.subdoc(copySource)).toBeDefined();
    const doc = view.collab.subdoc(copySource)!;
    doc.getText("html").insert(0, html);
    doc.getText("css").insert(0, "button{position:absolute;left:110px}");
  }
  view.write({
    html,
    css: "button{position:absolute;left:10px}",
    js: `addEventListener("message",e=>{
 if(e.data==="go") document.querySelector("button").click();
 if(e.data==="probe") parent.postMessage({checked:document.querySelector("input").checked},"*");
 })`,
  });
  const old = frames()[0]!;
  await expect
    .poll(() => {
      old.contentWindow?.postMessage("go", "*");
      return Array.from(frames()).some((f) => f !== old);
    })
    .toBe(true);
  return old;
}

it("follows a source click and applies the destination snapshot", async () => {
  const old = await enter("instant");
  let checked = false;
  const probe = (e: MessageEvent<unknown>) => {
    if (
      e.source === frames()[0]?.contentWindow &&
      e.data &&
      typeof e.data === "object" &&
      "checked" in e.data
    )
      checked = e.data.checked === true;
  };
  window.addEventListener("message", probe);
  try {
    await expect
      .poll(() => {
        frames()[0]?.contentWindow?.postMessage("probe", "*");
        return checked;
      })
      .toBe(true);
    expect(old.isConnected).toBe(false);
  } finally {
    window.removeEventListener("message", probe);
  }
});

it.each(["center", "bottom", "right"] as const)(
  "dismisses a %s overlay without reloading the base",
  async (position) => {
    const base = await enter("instant", position);
    const scrim = () =>
      document.querySelector<HTMLElement>(`[data-current][data-position="${position}"]`);
    await expect.poll(scrim).not.toBeNull();
    scrim()?.click();
    await expect.poll(() => frames().length).toBe(1);
    expect(frames()[0]).toBe(base);
  },
);

it("respects disabled outside dismissal and closes the overlay with Back", async () => {
  const base = await enter("instant", "right", false);
  const scrim = () => document.querySelector<HTMLElement>("[data-current][data-position]");
  await expect.poll(scrim).not.toBeNull();
  scrim()?.click();
  expect(frames()).toHaveLength(2);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
  await expect.poll(() => frames().length).toBe(1);
  expect(frames()[0]).toBe(base);
});

it("preloads the incoming screen and removes the outgoing iframe after push", async () => {
  const old = await enter("push");
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    await expect.poll(() => old.closest(".pv-layer")?.getAnimations().length).toBe(1);
    expect(frames()).toHaveLength(2);
  }
  await expect.poll(() => old.isConnected).toBe(false);
  expect(frames()).toHaveLength(1);
});

it("moves the matching button from its original rect to the checked layout", async () => {
  const old = await enter("smart");
  const overlay = () => document.querySelector<HTMLIFrameElement>(".pv-smart");
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    await expect.poll(overlay).not.toBeNull();
    expect(await commands.sampleSmartMotion()).toEqual([10, 60, 110]);
    expect(overlay()?.getAttribute("sandbox")).toBe("");
  }
  await expect.poll(() => old.isConnected, { timeout: 3500 }).toBe(false);
  expect(overlay()).toBeNull();
});
