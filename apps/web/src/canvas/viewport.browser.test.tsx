import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Shell } from "../shell/Shell";
import { MODE_STORAGE_KEY } from "../shell/ui-prefs";
import { UiPrefsProvider } from "../shell/UiPrefsProvider";
import { ThemeProvider, ToastProvider } from "../ui";
import { createCameraStore, type CameraStore } from "./camera";
import { boardToScreen, screenToBoard, type Point } from "./coords";
import { Viewport } from "./Viewport";
import { ZoomPill } from "./ZoomControls";

async function renderViewport(camera: CameraStore, onTap?: (point: Point) => void) {
  await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={{ mode: "classic", theme: "system" }}>
          <MemoryRouter>
            <Shell
              aria-label="Project editor"
              workspace={{ name: "Acme", href: "/w/acme" }}
              projectName="Checkout"
              boards={[{ id: "b1", name: "Board 1" }]}
              boardId="b1"
              zoom={<ZoomPill camera={camera} />}
            >
              <Viewport camera={camera} browse={onTap ? { onTap } : undefined}>
                <div
                  data-testid="marker"
                  style={{ position: "absolute", left: 100, top: 50, width: 40, height: 20 }}
                />
                <input
                  aria-label="Probe field"
                  style={{ position: "absolute", left: 300, top: 300 }}
                />
              </Viewport>
            </Shell>
          </MemoryRouter>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
}

function element(selector: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`Nothing matches ${selector}`);
  return found;
}

const marker = () => element("[data-testid=marker]").getBoundingClientRect();
const canvas = () => element(".cv");
const appMode = () => element(".v-app").dataset["mode"];

beforeEach(async () => {
  await page.viewport(1440, 900);
  localStorage.removeItem(MODE_STORAGE_KEY);
});

afterEach(() => {
  localStorage.removeItem(MODE_STORAGE_KEY);
  document.documentElement.removeAttribute("data-theme");
});

function wheel(target: HTMLElement, init: WheelEventInit) {
  target.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init }));
}

describe("viewport", () => {
  it("browses with touch pan, pinch and canvas-relative taps without capturing touch", async () => {
    const camera = createCameraStore();
    const onTap = vi.fn();
    await renderViewport(camera, onTap);
    const root = canvas();
    const capture = vi.spyOn(root, "setPointerCapture");
    const { left, top } = root.getBoundingClientRect();
    const touch = (type: string, pointerId: number, x: number, y: number) => {
      root.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
          pointerId,
          clientX: left + x,
          clientY: top + y,
        }),
      );
    };
    expect(root.querySelector(".bd-hint, .bd-zoom")).toBeNull();
    for (const type of ["gesturestart", "gesturechange"]) {
      expect(root.dispatchEvent(new Event(type, { cancelable: true }))).toBe(false);
    }

    touch("pointerdown", 1, 50, 80);
    touch("pointermove", 1, 70, 100);
    expect(camera.getSnapshot()).toEqual({ x: 20, y: 20, zoom: 1 });
    touch("pointerdown", 2, 170, 100);
    touch("pointermove", 2, 270, 100);
    expect(camera.getSnapshot()).toEqual({ x: -30, y: -60, zoom: 2 });
    touch("pointerup", 2, 270, 100);
    touch("pointerup", 1, 70, 100);
    touch("pointerdown", 3, 10, 20);
    touch("pointercancel", 3, 10, 20);
    touch("pointerdown", 4, 60, 90);
    touch("pointerup", 4, 60, 90);
    expect(onTap).toHaveBeenCalledExactlyOnceWith({ x: 60, y: 90 });
    expect(capture).not.toHaveBeenCalled();
    capture.mockRestore();
  });

  it("writes the camera to the layer transform without React", async () => {
    const camera = createCameraStore({ x: 40, y: 30, zoom: 2 });
    await renderViewport(camera);
    const layer = element(".cv__layer");
    expect(layer.style.transform).toBe("translate(40px, 30px) scale(2)");
    camera.panBy(10, 5);
    await expect.poll(() => layer.style.transform).toBe("translate(50px, 35px) scale(2)");
  });

  it("keeps the board point under a fixed screen point when switching Classic and Focus", async () => {
    const camera = createCameraStore({ x: 120, y: 80, zoom: 1.5 });
    await renderViewport(camera);
    expect(appMode()).toBe("classic");
    const fixed = { x: 700, y: 400 };
    const rectBefore = canvas().getBoundingClientRect();
    const boardPoint = screenToBoard(
      { x: fixed.x - rectBefore.left, y: fixed.y - rectBefore.top },
      camera.getSnapshot(),
    );
    const markerBefore = marker();

    await page.getByRole("radio", { name: "Focus" }).click();
    await expect.poll(appMode).toBe("focus");
    const rectFocus = canvas().getBoundingClientRect();
    expect(rectFocus.left).not.toBe(rectBefore.left);
    await expect
      .poll(() => {
        const after = boardToScreen(boardPoint, camera.getSnapshot());
        return [after.x + rectFocus.left, after.y + rectFocus.top];
      })
      .toEqual([fixed.x, fixed.y]);
    await expect.poll(() => Math.round(marker().left)).toBe(Math.round(markerBefore.left));
    expect(Math.round(marker().top)).toBe(Math.round(markerBefore.top));

    await page.getByRole("radio", { name: "Classic" }).click();
    await expect.poll(appMode).toBe("classic");
    await expect.poll(() => Math.round(marker().left)).toBe(Math.round(markerBefore.left));
    expect(Math.round(marker().top)).toBe(Math.round(markerBefore.top));
  });

  it("zooms with ctrl+wheel around the pointer and clamps at 400%", async () => {
    const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
    await renderViewport(camera);
    const rect = canvas().getBoundingClientRect();
    const init = { clientX: rect.left + 300, clientY: rect.top + 200, ctrlKey: true };
    const before = screenToBoard({ x: 300, y: 200 }, camera.getSnapshot());
    for (let i = 0; i < 40; i += 1) wheel(canvas(), { ...init, deltaY: -40 });
    const after = camera.getSnapshot();
    expect(after.zoom).toBe(4);
    const point = screenToBoard({ x: 300, y: 200 }, after);
    expect(point.x).toBeCloseTo(before.x, 6);
    expect(point.y).toBeCloseTo(before.y, 6);
  });

  it("pans with the plain wheel", async () => {
    const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
    await renderViewport(camera);
    wheel(canvas(), { deltaX: 12, deltaY: 40 });
    expect(camera.getSnapshot()).toEqual({ x: -12, y: -40, zoom: 1 });
  });

  it("pans with space+drag and the middle button, not with the primary button alone", async () => {
    const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
    await renderViewport(camera);
    const rect = canvas().getBoundingClientRect();
    const at = (dx: number, dy: number) => ({ clientX: rect.left + dx, clientY: rect.top + dy });
    const fire = (type: string, init: PointerEventInit) => {
      canvas().dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, ...init }),
      );
    };

    fire("pointerdown", { ...at(100, 100), button: 0, buttons: 1 });
    fire("pointermove", { ...at(150, 130), buttons: 1 });
    fire("pointerup", { ...at(150, 130), button: 0 });
    expect(camera.getSnapshot().x).toBe(0);

    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true }));
    expect(canvas().classList.contains("is-hand")).toBe(true);
    fire("pointerdown", { ...at(100, 100), button: 0, buttons: 1 });
    fire("pointermove", { ...at(150, 130), buttons: 1 });
    fire("pointerup", { ...at(150, 130), button: 0 });
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space", key: " ", bubbles: true }));
    expect(camera.getSnapshot()).toEqual({ x: 50, y: 30, zoom: 1 });
    expect(canvas().classList.contains("is-hand")).toBe(false);

    fire("pointerdown", { ...at(0, 0), button: 1, buttons: 4 });
    fire("pointermove", { ...at(-20, 10), buttons: 4 });
    fire("pointerup", { ...at(-20, 10), button: 1 });
    expect(camera.getSnapshot()).toEqual({ x: 30, y: 40, zoom: 1 });
  });

  it("does not start space-to-pan while typing in a field", async () => {
    const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
    await renderViewport(camera);
    const field = page.getByRole("textbox", { name: "Probe field" });
    await field.click();
    await userEvent.keyboard(" ");
    expect(canvas().classList.contains("is-hand")).toBe(false);
    await expect.element(field).toHaveValue(" ");
  });

  it("runs the view shortcuts and updates the zoom pill", async () => {
    const camera = createCameraStore({ x: 0, y: 0, zoom: 0.5 });
    await renderViewport(camera);
    await page.getByRole("radio", { name: "Focus" }).click();
    await expect.poll(appMode).toBe("focus");
    await expect.element(page.getByRole("button", { name: "Zoom menu" })).toHaveTextContent("50%");

    await userEvent.keyboard("{Shift>}0{/Shift}");
    await expect.poll(() => camera.getSnapshot().zoom).toBe(1);
    await expect.element(page.getByRole("button", { name: "Zoom menu" })).toHaveTextContent("100%");
  });

  it("offers the zoom dock in Classic and the zoom menu", async () => {
    const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
    await renderViewport(camera);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(() => camera.getSnapshot().zoom).toBeCloseTo(1.25, 5);
    await page.getByRole("button", { name: "Zoom menu" }).click();
    await page.getByRole("menuitem", { name: "200%" }).click();
    await expect.poll(() => camera.getSnapshot().zoom).toBe(2);
  });
});
