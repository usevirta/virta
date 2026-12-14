import { z } from "zod";
import { MAX_ZOOM, MIN_ZOOM, type CameraStore } from "../../canvas/camera";
import type { Camera } from "../../canvas/coords";

/** Leave room for the Focus pills when opening a board for the first time. */
export const DEFAULT_CAMERA: Camera = { x: 96, y: 96, zoom: 1 };

const cameraSchema = z.object({
  x: z.number(),
  y: z.number(),
  zoom: z.number().min(MIN_ZOOM).max(MAX_ZOOM),
});
const viewSchema = z.object({
  boardId: z.string(),
  cameras: z.record(z.string(), cameraSchema.optional().catch(undefined)).catch({}),
});

/** Browser-local navigation only. A damaged camera should not lose the other boards' views. */
export function readProjectView(projectId: string) {
  try {
    const raw = globalThis.localStorage?.getItem(`virta.view.${projectId}`);
    return raw ? viewSchema.parse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function saveView(projectId: string, boardId: string, camera: Camera) {
  // Present can open another tab on this project. Keep its updates to other boards.
  const cameras = readProjectView(projectId)?.cameras ?? {};
  cameras[boardId] = camera;
  try {
    globalThis.localStorage?.setItem(
      `virta.view.${projectId}`,
      JSON.stringify({ boardId, cameras }),
    );
  } catch {
    // Storage can be blocked or full. The board is still in the URL.
  }
}

/** Save the board immediately, then flush pending movement on switch, unmount or page hide. */
export function rememberView(
  projectId: string,
  boardId: string,
  camera: CameraStore,
  isCurrent: () => boolean,
) {
  let last = camera.getSnapshot();
  saveView(projectId, boardId, last);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    saveView(projectId, boardId, last);
  };
  const unsubscribe = camera.subscribe(() => {
    const next = camera.getSnapshot();
    if (next === last || !isCurrent()) return;
    last = next;
    clearTimeout(timer);
    timer = setTimeout(flush, 300);
  });
  window.addEventListener("pagehide", flush);
  return () => {
    unsubscribe();
    window.removeEventListener("pagehide", flush);
    flush();
  };
}
