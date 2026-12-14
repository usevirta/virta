import {
  addPage,
  DocId,
  PageId,
  NodeId,
  SnapshotId,
  Vid,
  type ProjectDocAccessor,
} from "@virta/schema";
import { createFlow, setPageAllowFrames } from "@virta/schema/ops";
import { BOARD, frame } from "@virta/schema/ops/test-utils";
import { beforeEach, describe, expect, inject, it, vi } from "vitest";
import { commands, page } from "vitest/browser";
import {
  FRAME,
  PAGE,
  SOURCE,
  inlineRuntimeDocument,
  renderFrame,
  renderFrames,
} from "../../canvas/frame/frame-test-utils";
import { usePageSource } from "../../collab/usePageSource";
import { ToastProvider } from "../../ui";
import { PrototypeViewer } from "./PrototypeViewer";
import type { FrameEnv } from "../../canvas/frame/frame-env";

declare module "vitest/browser" {
  interface BrowserCommands {
    sampleSmartMotion: () => Promise<number[]>;
  }
}

const runtime = vi.hoisted(() => ({ code: "", shellUrl: "" }));
vi.mock("../../canvas/frame/frame-env", () => {
  const env: FrameEnv = {
    get shellUrl() {
      return runtime.shellUrl;
    },
    compose: (input) => inlineRuntimeDocument(runtime.code, input),
  };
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

function viewer(project: ProjectDocAccessor) {
  return (
    <ToastProvider>
      <PrototypeViewer
        projectId="demo"
        project={project}
        boardId={BOARD}
        frame={FRAME}
        close={() => {}}
      />
    </ToastProvider>
  );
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
      if (position)
        createFlow(project, BOARD, {
          from: { frameId: destination, vid: Vid.parse("button01") },
          to: { action: "close-overlay" },
        });
      return (
        <>
          {duplicate && <PreloadCopy />}
          {viewer(project)}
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
 if(e.data==="empty") document.body.click();
 if(e.data==="logic") {
   const input=document.querySelector("input");
   input.onclick=event=>{event.stopPropagation(); document.querySelector("button").style.left="42px";};
   input.click();
 }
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

it("replaces the viewer iframe when the page switches to the shell and back", async () => {
  runtime.shellUrl = await commands.serveFrameShell();
  const { project, collab, write } = await renderFrame({}, viewer);
  const ops = { project, role: "editor" as const };
  await expect.poll(() => collab.subdoc(SOURCE)).toBeDefined();
  await expect.poll(() => frames()[0]?.hasAttribute("srcdoc")).toBe(true);
  const initial = frames()[0]!;
  write({ js: 'parent.postMessage(location.href, "*")' });
  let locationSeen: unknown;
  const report = (event: MessageEvent<unknown>) => {
    if (event.source === frames()[0]?.contentWindow && typeof event.data === "string")
      locationSeen = event.data;
  };
  window.addEventListener("message", report);
  try {
    setPageAllowFrames(ops, PAGE, true);
    await expect.poll(() => locationSeen).toBe(runtime.shellUrl);
    const shell = frames()[0]!;
    expect(initial.isConnected).toBe(false);
    expect(shell.src).toBe(runtime.shellUrl);
    expect(shell.hasAttribute("srcdoc")).toBe(false);
    setPageAllowFrames(ops, PAGE, false);
    await expect.poll(() => locationSeen).toBe("about:srcdoc");
    expect(shell.isConnected).toBe(false);
    expect(frames()[0]?.hasAttribute("srcdoc")).toBe(true);
  } finally {
    window.removeEventListener("message", report);
  }
});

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
    // The overlay mounts after its frame loads, which takes longer on slow runners.
    await expect.poll(scrim, { timeout: 10_000 }).not.toBeNull();
    scrim()?.click();
    await expect.poll(() => frames().length).toBe(1);
    expect(frames()[0]).toBe(base);
  },
);

it("respects disabled outside dismissal and closes the overlay with Back", async () => {
  const base = await enter("instant", "right", false);
  const scrim = () => document.querySelector<HTMLElement>("[data-current][data-position]");
  // The overlay mounts after its frame loads, which takes longer on slow runners.
  await expect.poll(scrim, { timeout: 10_000 }).not.toBeNull();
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

async function checkSmartMotion(width: number) {
  const old = await enter("smart");
  const overlay = () => document.querySelector<HTMLIFrameElement>(".pv-smart");
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    await expect.poll(overlay).not.toBeNull();
    expect(await commands.sampleSmartMotion()).toEqual([10, 60, 110]);
    expect(overlay()?.getAttribute("sandbox")).toBe("");
  }
  await expect.poll(() => old.isConnected, { timeout: 3500 }).toBe(false);
  expect(overlay()).toBeNull();
  expect(frames()[0]?.offsetWidth).toBe(width);
}

it("animates the matching button at the designed width", async ({ onTestFinished }) => {
  const { innerWidth, innerHeight } = window;
  onTestFinished(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1440, 900);
  await checkSmartMotion(400);
  expect(document.querySelector(".pv-bar")).not.toBeNull();
  expect(document.querySelector(".pv-foot")).not.toBeNull();
  expect(document.querySelector(".pv-fab")).toBeNull();
  expect(page.getByRole("radio", { name: "Fit to screen" }).elements()).toHaveLength(0);
});

it("flashes flow sources in both layers on empty and page-handled clicks and can pin them", async ({
  onTestFinished,
}) => {
  const { innerWidth, innerHeight } = window;
  onTestFinished(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1440, 900);
  await enter("instant", "center");
  const boxes = () => document.querySelectorAll<HTMLElement>(".pv-hotspot");
  await expect.poll(() => document.querySelector("[data-current][data-position]")).not.toBeNull();
  expect(boxes()).toHaveLength(0);
  for (const action of ["empty", "logic"]) {
    frames()[1]?.contentWindow?.postMessage(action, "*");
    await expect.poll(() => boxes().length).toBe(2);
    expect(getComputedStyle(boxes()[0]!).pointerEvents).toBe("none");
    if (action === "logic") expect(boxes()[1]?.style.left).toBe("42px");
    await expect.poll(() => boxes().length, { timeout: 2500 }).toBe(0);
  }
  const toggle = document.querySelector<HTMLButtonElement>(".pv-bar button[aria-pressed]")!;
  toggle.click();
  await expect.poll(() => boxes().length).toBe(2);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(boxes()[0]!.hasAttribute("data-flash")).toBe(false);
  toggle.click();
  await expect.poll(() => boxes().length).toBe(0);
});

describe("on a small screen", () => {
  beforeEach(async () => {
    const { innerWidth, innerHeight } = window;
    await page.viewport(390, 844);
    return () => page.viewport(innerWidth, innerHeight);
  });

  it("opens controls over the full stage without resizing the page", async ({ onTestFinished }) => {
    const fullscreen = vi.spyOn(document, "fullscreenEnabled", "get").mockReturnValue(false);
    onTestFinished(() => {
      fullscreen.mockRestore();
    });
    await renderFrame({}, viewer);
    await expect.poll(() => frames()[0]?.offsetHeight).toBe(844);
    expect(document.querySelector(".pv-bar, .pv-foot, .pv-sheet")).toBeNull();
    const fab = page.getByRole("button", { name: "Prototype controls" });
    await fab.click();
    const sheet = page.getByRole("dialog", { name: "Prototype controls" });
    await expect.element(sheet).toBeVisible();
    await expect.element(sheet.getByRole("button", { name: "Back" })).toBeDisabled();
    await expect.element(sheet.getByRole("button", { name: "Restart" })).toBeVisible();
    await expect.element(sheet.getByRole("button", { name: "Close" })).toBeVisible();
    await expect.element(sheet.getByRole("button", { name: "Present" })).not.toBeInTheDocument();
    expect(document.querySelector(".pv-bar, .pv-foot")).toBeNull();
    expect(frames()[0]?.getBoundingClientRect()).toMatchObject({
      x: 0,
      y: 0,
      width: 390,
      height: 844,
    });
    await fab.click();
    await expect.element(sheet).not.toBeInTheDocument();
  });

  it("reflows at the stage width and switches back to the designed viewport", async () => {
    await renderFrame({ viewport: { breakpointId: "desktop", width: 1440, height: 900 } }, viewer);
    await expect.poll(() => frames()[0]?.offsetWidth).toBe(390);
    const iframe = frames()[0]!;
    const scale = () => iframe.getBoundingClientRect().width / iframe.offsetWidth;
    expect(scale()).toBe(1);
    await page.getByRole("button", { name: "Prototype controls" }).click();
    await page.getByRole("radio", { name: "As designed · Desktop 1440" }).click();
    await expect.poll(() => iframe.offsetWidth).toBe(1440);
    expect(scale()).toBeGreaterThan(0);
    expect(scale()).toBeLessThan(0.3);
    await page.getByRole("radio", { name: "Fit to screen" }).click();
    await expect.poll(() => iframe.offsetWidth).toBe(390);
    expect(scale()).toBe(1);
  });

  it("fills the width with a bottom overlay and keeps both pinned hotspots inside the stage", async () => {
    await enter("instant", "bottom");
    const sheet = () => document.querySelector('[data-current][data-position="bottom"]');
    await expect.poll(sheet, { timeout: 10_000 }).not.toBeNull();
    const overlay = frames()[1]!;
    expect(overlay.offsetWidth).toBe(390);
    expect(overlay.getBoundingClientRect().width).toBe(390);
    await page.getByRole("button", { name: "Prototype controls" }).click();
    await page.getByRole("button", { name: "Hotspots" }).click();
    const hotspots = () => document.querySelectorAll(".pv-hotspot");
    await expect.poll(() => hotspots().length).toBe(2);
    const stage = document.querySelector(".pv-stage")!.getBoundingClientRect();
    for (const hotspot of hotspots()) {
      const box = hotspot.getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(stage.left);
      expect(box.right).toBeLessThanOrEqual(stage.right);
      expect(box.top).toBeGreaterThanOrEqual(stage.top);
      expect(box.bottom).toBeLessThanOrEqual(stage.bottom);
    }
  });

  it("animates the matching button at the fitted width", () => checkSmartMotion(390));
});
