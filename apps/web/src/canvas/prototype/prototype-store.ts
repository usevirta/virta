import { createContext, useContext, useSyncExternalStore } from "react";
import type { VidRectMap } from "../frame/FrameHost";

/** What "Present" starts from: a frame, or a named starting point on it. */
export type PresentTarget = { frameId: string; startId?: string };

export type PrototypeState = {
  /** The Prototype tab is the open inspector tab: arrows show and frames report element rects. */
  active: boolean;
  /** The flow selected by clicking its arrow; local view state, never in the document. */
  flowId: string | null;
};

/**
 * Local prototype view state of an open board (06 · Flows): whether arrows are shown, the selected
 * flow, and the last known element rects of each frame (the runtime `vid → rect` map). Rects stay
 * after a frame stops rendering live, so arrows keep their place while it shows a thumbnail.
 */
export type PrototypeStore = {
  getSnapshot: () => PrototypeState;
  subscribe: (listener: () => void) => () => void;
  setActive: (active: boolean) => void;
  selectFlow: (flowId: string | null) => void;
  reportRects: (frameId: string, rects: VidRectMap) => void;
  rectsOf: (frameId: string) => VidRectMap | undefined;
  /** Changes whenever a frame reports rects. */
  rectsVersion: () => number;
  subscribeRects: (listener: () => void) => () => void;
  /** Starts the prototype viewer; null until a viewer is available (M7-07). */
  present: ((target: PresentTarget) => void) | null;
};

function listenerSet() {
  const listeners = new Set<() => void>();
  return {
    add: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit: () => {
      for (const listener of listeners) listener();
    },
  };
}

export function createPrototypeStore(present: PrototypeStore["present"] = null): PrototypeStore {
  let state: PrototypeState = { active: false, flowId: null };
  const rects = new Map<string, VidRectMap>();
  let version = 0;
  const stateListeners = listenerSet();
  const rectListeners = listenerSet();
  const set = (next: Partial<PrototypeState>) => {
    state = { ...state, ...next };
    stateListeners.emit();
  };
  return {
    getSnapshot: () => state,
    subscribe: stateListeners.add,
    setActive(active) {
      if (active !== state.active) set({ active });
    },
    selectFlow(flowId) {
      if (flowId !== state.flowId) set({ flowId });
    },
    reportRects(frameId, map) {
      if (rects.get(frameId) === map) return;
      rects.set(frameId, map);
      version += 1;
      rectListeners.emit();
    },
    rectsOf: (frameId) => rects.get(frameId),
    rectsVersion: () => version,
    subscribeRects: rectListeners.add,
    present,
  };
}

/** The prototype state of the open board; null outside an editor. */
export const PrototypeContext = createContext<PrototypeStore | null>(null);

const IDLE: PrototypeState = { active: false, flowId: null };
const NOBODY = () => () => undefined;

/** The state of a prototype store; idle without one. */
export function usePrototypeState(store: PrototypeStore | null): PrototypeState {
  return useSyncExternalStore(store?.subscribe ?? NOBODY, store ? store.getSnapshot : () => IDLE);
}

/** The prototype store of the board around (frames read it); null outside an editor. */
export function usePrototype(): { store: PrototypeStore | null; state: PrototypeState } {
  const store = useContext(PrototypeContext);
  return { store, state: usePrototypeState(store) };
}
