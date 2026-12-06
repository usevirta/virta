import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { setFrameInteraction } from "../../shortcuts/registry";
import type { SelectedElement } from "./FrameHost";
import type { SelectionStore } from "../selection/selection-store";
import type { FrameMode } from "@virta/runtime/protocol";
import type { NodeId } from "@virta/schema";

export type { FrameMode };

/**
 * Frame modes (03 · Frame modes), local view state like the selection:
 * - `board` (default): the frame is a live picture; the selection layer above it takes the
 *   pointer and a click selects the frame.
 * - `interact`: Enter on the selected frame (or Interact in edit mode); pointer and keys go to
 *   the iframe, the page works as in a browser. Esc exits.
 * - `edit`: double click on the frame; the runtime highlights the hovered element and a click
 *   selects it (`element`). It takes the page lock; without it the frame stays read-only and
 *   selection still works for inspection. Esc exits.
 *
 * Only one frame is active at a time, and it stays the only selected node: selecting anything
 * else, deselecting or deleting it goes back to board mode.
 */
export type FrameModeState = {
  frameId: NodeId | null;
  mode: FrameMode;
  /** The element selected in edit mode. */
  element: SelectedElement | null;
  /**
   * A point in frame document pixels whose element edit mode should select once the runtime
   * runs (the double click that entered it); null when there is none.
   */
  pick: { x: number; y: number } | null;
};

export type FrameModeStore = {
  getSnapshot: () => FrameModeState;
  subscribe: (listener: () => void) => () => void;
  /** Activates `frameId` in `mode` (`board` exits). */
  enter: (frameId: NodeId, mode: FrameMode, pick?: { x: number; y: number }) => void;
  /** Back to board mode. */
  exit: () => void;
  /** Stores the element selected in the active frame; ignored outside edit mode. */
  selectElement: (frameId: NodeId, element: SelectedElement | null) => void;
};

export const BOARD_MODE: FrameModeState = {
  frameId: null,
  mode: "board",
  element: null,
  pick: null,
};

export function createFrameModeStore(): FrameModeStore {
  let state = BOARD_MODE;
  const listeners = new Set<() => void>();
  const set = (next: FrameModeState) => {
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    enter(frameId, mode, pick) {
      if (mode === "board") {
        set(BOARD_MODE);
        return;
      }
      const same = state.frameId === frameId;
      if (same && state.mode === mode && pick === undefined) return;
      set({
        frameId,
        mode,
        // The selected element stays while edit mode does.
        element: same && mode === "edit" && state.mode === "edit" ? state.element : null,
        pick: mode === "edit" ? (pick ?? null) : null,
      });
    },
    exit() {
      set(BOARD_MODE);
    },
    selectElement(frameId, element) {
      if (state.mode !== "edit" || state.frameId !== frameId) return;
      set({ ...state, element, pick: null });
    },
  };
}

/** The editor's frame mode store; null outside the editor (frames stay in board mode). */
export const FrameModeContext = createContext<FrameModeStore | null>(null);

const NO_SUBSCRIPTION = () => () => undefined;
const BOARD_SNAPSHOT = () => BOARD_MODE;

export function useFrameModeState(store: FrameModeStore | null): FrameModeState {
  return useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    store?.getSnapshot ?? BOARD_SNAPSHOT,
    store?.getSnapshot ?? BOARD_SNAPSHOT,
  );
}

/** The mode of one frame: its own when it is the active frame, `board` otherwise. */
export function useFrameModeOf(frameId: NodeId): {
  store: FrameModeStore | null;
  mode: FrameMode;
  element: SelectedElement | null;
  pick: FrameModeState["pick"];
} {
  const store = useContext(FrameModeContext);
  const state = useFrameModeState(store);
  const active = state.frameId === frameId;
  return {
    store,
    mode: active ? state.mode : "board",
    element: active ? state.element : null,
    pick: active ? state.pick : null,
  };
}

/**
 * Keeps the mode consistent with the rest of the editor: the active frame must stay the only
 * selected node, and canvas shortcuts stay off while a frame is in interaction mode (the page
 * owns the keys then, see `setFrameInteraction`).
 */
export function useFrameModeSync(store: FrameModeStore, selection: SelectionStore): void {
  useEffect(() => {
    const check = () => {
      const { frameId } = store.getSnapshot();
      if (frameId === null) return;
      const ids = selection.getSnapshot();
      if (ids.length !== 1 || ids[0] !== frameId) store.exit();
    };
    const offSelection = selection.subscribe(check);
    const offMode = store.subscribe(() => {
      check();
      setFrameInteraction(store.getSnapshot().mode === "interact");
    });
    return () => {
      offSelection();
      offMode();
      store.exit();
      setFrameInteraction(false);
    };
  }, [store, selection]);
}
