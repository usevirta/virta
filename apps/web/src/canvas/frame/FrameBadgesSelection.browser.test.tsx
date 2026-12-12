import { BOARD } from "@virta/schema/ops/test-utils";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Shell } from "../../shell/Shell";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { ThemeProvider, ToastProvider } from "../../ui";
import { createCameraStore } from "../camera";
import { createSelectionStore } from "../selection/selection-store";
import { SelectionLayer } from "../selection/SelectionLayer";
import { Viewport } from "../Viewport";
import { FRAME, renderFrame } from "./frame-test-utils";
import type { FrameEnv } from "./frame-env";
import type * as FrameHostModule from "./FrameHost";
import type { FrameHost, FrameHostState } from "./FrameHost";

const hosts = vi.hoisted(() => ({
  emit: null as ((patch: Partial<FrameHostState>) => void) | null,
}));

vi.mock("./frame-env", () => {
  const env: FrameEnv = { compose: () => "<!doctype html>" };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

vi.mock("./FrameHost", async (importOriginal) => {
  const actual = await importOriginal<typeof FrameHostModule>();
  return {
    ...actual,
    createFrameHost: (): FrameHost => {
      let state: FrameHostState = {
        height: null,
        capped: false,
        errors: [],
        suppressed: 0,
        navigated: false,
        rects: null,
      };
      const listeners = new Set<() => void>();
      hosts.emit = (patch) => {
        state = { ...state, ...patch };
        for (const listener of listeners) listener();
      };
      return {
        update: () => undefined,
        cancelReload: () => undefined,
        setCaptureTarget: () => undefined,
        setPrototype: () => undefined,
        collectSmart: () => Promise.resolve([]),
        setMode: () => undefined,
        setTrackRects: () => undefined,
        commentAt: () => Promise.resolve(null),
        selectAt: () => undefined,
        stopRecording: () => undefined,
        inspect: () => undefined,
        getState: () => state,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        dispose: () => undefined,
      };
    },
  };
});

describe("frame label above the selection surface", () => {
  it("opens the error list on hover and selects the frame on a label click", async () => {
    await page.viewport(1440, 900);
    const store = createSelectionStore();
    const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
    const { screen } = await renderFrame(
      { x: 20, y: 100, w: 400, viewport: { width: 400, height: 200 } },
      (project, nodes) => (
        <ThemeProvider>
          <ToastProvider>
            <UiPrefsProvider saved={{ mode: "classic", theme: "light" }}>
              <MemoryRouter>
                <Shell
                  aria-label="Project editor"
                  workspace={{ name: "Acme", href: "/w/acme" }}
                  projectName="Checkout"
                  boards={[{ id: "b1", name: "Board 1" }]}
                  boardId="b1"
                >
                  <Viewport
                    camera={camera}
                    overlay={<SelectionLayer project={project} boardId={BOARD} store={store} />}
                  >
                    {nodes}
                  </Viewport>
                </Shell>
              </MemoryRouter>
            </UiPrefsProvider>
          </ToastProvider>
        </ThemeProvider>
      ),
    );
    await expect.poll(() => hosts.emit).not.toBeNull();
    hosts.emit?.({ errors: [{ kind: "error", message: "TypeError: boom", line: 3 }] });

    const badge = screen.getByRole("img", { name: "1 JavaScript error in the page" });
    await expect.element(badge).toBeVisible();
    // The surface is on top until the pointer moves; a real move (not the actionability wait)
    // is what hands the badge the pointer.
    await userEvent.hover(badge, { force: true, position: { x: 4, y: 4 } });
    await userEvent.hover(badge, { force: true, position: { x: 8, y: 8 } });
    await expect.element(screen.getByRole("tooltip")).toHaveTextContent("TypeError: boom · line 3");

    await userEvent.unhover(badge, { force: true });
    const label = document.querySelector<HTMLElement>(".nd-flabel__main");
    if (!label) throw new Error("No frame label");
    await userEvent.click(label, { force: true });
    await expect.poll(() => store.getSnapshot()).toEqual([FRAME]);
  });
});
