import { createContext, useContext, useSyncExternalStore } from "react";
import type { CameraStore } from "./camera";
import type { Camera } from "./coords";

/** The camera store of the viewport above, for the layers drawn inside it. */
export const CameraContext = createContext<CameraStore | null>(null);

export function useCameraStore(): CameraStore {
  const store = useContext(CameraContext);
  if (!store) throw new Error("useCameraStore must be used inside the Viewport");
  return store;
}

/** Re-renders on every camera change. Layers that only need a derived value should select it. */
export function useCamera(store: CameraStore): Camera {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/** Zoom as a whole percentage; re-renders only when the displayed number changes. */
export function useZoomPercent(store: CameraStore): number {
  return useSyncExternalStore(store.subscribe, () => Math.round(store.getSnapshot().zoom * 100));
}
