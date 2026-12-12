import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { renderFrame } from "./frame-test-utils";
import type { FrameEnv } from "./frame-env";
import type * as FrameHostModule from "./FrameHost";
import type { FrameHost, FrameHostState } from "./FrameHost";

/** The host the frame created; the test plays the page reporting errors through it. */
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

describe("FrameBadges", () => {
  // Frames go live one animation frame after mounting: wait for this test's own host.
  beforeEach(() => {
    hosts.emit = null;
  });

  it("shows a badge when the page reports JS errors, with the list on hover", async () => {
    const { screen } = await renderFrame();
    await expect.poll(() => hosts.emit).not.toBeNull();
    expect(document.querySelector("[data-testid=frame-errors]")).toBeNull();

    hosts.emit?.({
      errors: [
        { kind: "error", message: "TypeError: x is undefined", line: 12 },
        { kind: "console", message: "Request failed" },
      ],
      suppressed: 4,
    });
    const badge = screen.getByRole("img", { name: "6 JavaScript errors in the page" });
    await expect.element(badge).toBeVisible();
    await expect.element(badge).toHaveTextContent("JS error");

    await userEvent.hover(badge);
    const tooltip = screen.getByRole("tooltip");
    await expect.element(tooltip).toBeInTheDocument();
    expect(tooltip.element().textContent).toBe(
      "TypeError: x is undefined · line 12Request failedand 4 more",
    );

    hosts.emit?.({ errors: [], suppressed: 0 });
    await expect.poll(() => document.querySelector("[data-testid=frame-errors]")).toBeNull();
  });

  it("flags an auto height capped at the maximum", async () => {
    const { screen } = await renderFrame({ viewport: { width: 400, height: "auto" } });
    await expect.poll(() => hosts.emit).not.toBeNull();
    hosts.emit?.({ height: 20_000, capped: true });
    await expect.element(screen.getByText("Height capped")).toBeVisible();
  });

  it("shows the failed snapshot with the broken action until the replay succeeds", async () => {
    const { screen } = await renderFrame();
    await expect.poll(() => hosts.emit).not.toBeNull();
    const snapshot = { seed: "snap00000001", deterministic: false, actions: [] };
    hosts.emit?.({
      snapshot: {
        snapshot,
        repairs: [],
        failure: { actionIndex: 2, reason: "target not found: zzzzzzzz" },
      },
    });
    const badge = screen.getByRole("img", { name: "Action 3 failed: target not found: zzzzzzzz" });
    await expect.element(badge).toBeVisible();
    await expect.element(badge).toHaveTextContent("Snapshot failed");

    hosts.emit?.({
      snapshot: { snapshot, repairs: [], failure: { actionIndex: null, reason: "timed out" } },
    });
    await expect
      .element(screen.getByRole("img", { name: "The snapshot could not be applied: timed out" }))
      .toBeVisible();

    hosts.emit?.({ snapshot: { snapshot, repairs: [] } });
    await expect
      .poll(() => document.querySelector("[data-testid=frame-snapshot-error]"))
      .toBeNull();
  });

  it("flags a page that navigated away from its document until the host clears it", async () => {
    const { screen } = await renderFrame();
    await expect.poll(() => hosts.emit).not.toBeNull();
    hosts.emit?.({ navigated: true });
    const badge = screen.getByRole("img", {
      name: "The page tried to leave its document and was loaded again",
    });
    await expect.element(badge).toBeVisible();
    await expect.element(badge).toHaveTextContent("Navigation blocked");
    hosts.emit?.({ navigated: false });
    await expect.poll(() => document.querySelector("[data-testid=frame-navigated]")).toBeNull();
  });
});
