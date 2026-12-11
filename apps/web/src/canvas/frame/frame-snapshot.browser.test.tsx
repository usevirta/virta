/**
 * Frames apply their snapshot (M6-06) with the real runtime bundle: the frame's snapshot is
 * composed into its document, replayed after every load, and a broken target shows on the label.
 */
import { SnapshotId, type Action } from "@virta/schema";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Shell } from "../../shell/Shell";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { ThemeProvider, ToastProvider } from "../../ui";
import { createCameraStore } from "../camera";
import { Viewport } from "../Viewport";
import { setSnapshotEngineRefresher } from "./engine-refresh";
import { inlineRuntimeDocument, PAGE, renderFrame, SOURCE } from "./frame-test-utils";
import type { FrameEnv } from "./frame-env";
import type { ReactNode } from "react";

const runtime = vi.hoisted(() => ({ code: "", engine: true, refreshes: 0 }));

// Frames load the real runtime bundle, inlined instead of fetched from a render origin.
vi.mock("./frame-env", () => {
  const env: FrameEnv = {
    compose: (input) => inlineRuntimeDocument(runtime.code, input, runtime.engine),
  };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

runtime.code = inject("runtimeBundle");

const SNAPSHOT = SnapshotId.parse("snap00000001");

const PAGE_HTML =
  '<label data-vid="a1b2c3d4"><input type="checkbox" data-vid="b2c3d4e5"> Accept the terms</label>';
/** Answers `probe` with the checkbox state and whether the page was edited. */
const PAGE_JS = `addEventListener("message", (event) => {
  if (event.data !== "probe") return;
  parent.postMessage({
    probe: {
      checked: document.querySelector("input").checked,
      edited: document.getElementById("edited") !== null,
    },
  }, "*");
});`;

const CHECKED: Action[] = [{ t: "check", target: { vid: "b2c3d4e5" }, checked: true }];
const BROKEN: Action[] = [...CHECKED, { t: "click", target: { vid: "zzzzzzzz" } }];

type Options = { wrap?: (nodes: ReactNode) => ReactNode };

async function renderSnapshotFrame(actions: Action[], { wrap }: Options = {}) {
  const rendered = await renderFrame(
    { x: 40, y: 120, w: 400, h: 200, snapshotId: SNAPSHOT },
    (project, nodes) => {
      project.snapshots.set(
        SNAPSHOT,
        { id: SNAPSHOT, pageId: PAGE, name: "Terms accepted", actions },
        "system",
      );
      return wrap ? wrap(nodes) : nodes;
    },
  );
  await expect.poll(() => rendered.collab.subdoc(SOURCE)).toBeDefined();
  rendered.write({ html: PAGE_HTML, js: PAGE_JS });
  /** The page's answer to a probe, once the written document runs. */
  const probe = async () => {
    let answer: unknown = null;
    const onMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (event.source === rendered.iframe()?.contentWindow && data && typeof data === "object")
        if ("probe" in data) answer = data.probe;
    };
    window.addEventListener("message", onMessage);
    try {
      await expect
        .poll(() => {
          rendered.iframe()?.contentWindow?.postMessage("probe", "*");
          return answer;
        })
        .not.toBeNull();
    } finally {
      window.removeEventListener("message", onMessage);
    }
    return answer as { checked: boolean; edited: boolean };
  };
  return { ...rendered, probe };
}

describe("frame snapshots", () => {
  afterEach(() => {
    runtime.engine = true;
    setSnapshotEngineRefresher(null);
  });

  it("shows the checkbox checked after load and after an html edit", async () => {
    const frame = await renderSnapshotFrame(CHECKED);
    await expect.element(frame.screen.getByText("Terms accepted")).toBeVisible();
    await expect.poll(frame.probe).toEqual({ checked: true, edited: false });

    frame.write({ html: `${PAGE_HTML}<p id="edited">Edited</p>` });
    // The edit reloads the document, whose runtime replays the snapshot again.
    await expect.poll(frame.probe).toEqual({ checked: true, edited: true });
    expect(document.querySelector("[data-testid=frame-snapshot-error]")).toBeNull();
  });

  it("shows the error badge with the broken action", async () => {
    const frame = await renderSnapshotFrame(BROKEN);
    const badge = frame.screen.getByRole("img", {
      name: "Action 2 failed: target not found: zzzzzzzz",
    });
    await expect.element(badge).toBeVisible();
    await expect.element(badge).toHaveTextContent("Snapshot failed");
    // The page keeps the state reached before the broken action.
    await expect.poll(frame.probe).toEqual({ checked: true, edited: false });
    await userEvent.hover(badge);
    await expect
      .element(frame.screen.getByRole("tooltip"))
      .toHaveTextContent("Action 2 failed: target not found: zzzzzzzz");
  });

  it("shows the error badge when the snapshot engine did not load", async () => {
    runtime.engine = false;
    setSnapshotEngineRefresher(() => {
      runtime.refreshes++;
    });

    const frame = await renderSnapshotFrame(CHECKED);
    const badge = frame.screen.getByRole("img", {
      name: "The snapshot could not be applied: The snapshot engine did not load",
    });
    await expect.element(badge).toHaveTextContent("Snapshot failed");
    // The page still renders, in its default state.
    await expect.poll(frame.probe).toEqual({ checked: false, edited: false });
    // The manifest is fetched again, for an engine that loads.
    expect(runtime.refreshes).toBeGreaterThan(0);
  });
});

/**
 * Visual check against the mock (board.js frame badges, `.bd-lbadge--error`): run with
 * `VITE_FRAME_SNAPSHOT_SHOTS=1` to save the failed snapshot badge in Classic and Focus, light and
 * dark, under `apps/web/.vitest/frame-snapshots/` (ignored by git).
 */
const SHOTS: unknown = import.meta.env.VITE_FRAME_SNAPSHOT_SHOTS;
const SHOTS_DIR = "../../../.vitest/frame-snapshots";
const COMBOS = (["classic", "focus"] as const).flatMap((mode) =>
  (["light", "dark"] as const).map((theme) => ({ mode, theme })),
);

describe.runIf(SHOTS === "1")("frame snapshot screenshots", () => {
  it.each(COMBOS)("$mode $theme", async ({ mode, theme }) => {
    await page.viewport(1280, 800);
    const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
    const frame = await renderSnapshotFrame(BROKEN, {
      wrap: (nodes) => (
        <ThemeProvider>
          <ToastProvider>
            <UiPrefsProvider saved={{ mode, theme }}>
              <MemoryRouter>
                <Shell
                  aria-label="Project editor"
                  workspace={{ name: "Acme", href: "/w/acme" }}
                  projectName="Checkout"
                  boards={[{ id: "b1", name: "Board 1" }]}
                  boardId="b1"
                >
                  <Viewport camera={camera}>{nodes}</Viewport>
                </Shell>
              </MemoryRouter>
            </UiPrefsProvider>
          </ToastProvider>
        </ThemeProvider>
      ),
    });
    const badge = frame.screen.getByRole("img", { name: /^Action 2 failed/ });
    await expect.element(badge).toBeVisible();
    await userEvent.hover(badge);
    await expect.element(frame.screen.getByRole("tooltip")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await page.screenshot({ path: `${SHOTS_DIR}/snapshot-error-${mode}-${theme}.png` });
  });
});
