import { listPanels, setPanelController, type PanelDef, type Placement } from "./panels/registry";
import type { MenuEntry, MenuItem } from "../ui";

/** A viewport rectangle (client coordinates), for example the bounds of the selection. */
export type AnchorRect = { left: number; top: number; width: number; height: number };

export type OpenPanel = {
  id: string;
  placement: Placement;
  params: unknown;
  /** Changes when the panel restarts; the host keys the component by it. */
  instance: number;
};

/** Board menu entries; `radialLabel` is the short label used in the Focus radial menu. */
export type BoardMenuItem = MenuItem & { radialLabel?: string };
export type BoardMenuEntry = BoardMenuItem | Exclude<MenuEntry, MenuItem>;

export type BoardMenuState = {
  entries: readonly BoardMenuEntry[];
  radial?: readonly BoardMenuItem[];
  point: { x: number; y: number };
  instance: number;
};

export type ShellState = {
  /** Open panels in opening order; tab placements hold at most one entry (the selected tab). */
  panels: readonly OpenPanel[];
  /** Focus: the navigation card is shown. */
  navOpen: boolean;
  /** Focus: the contextual inspector card may show (closed with its close button or Esc). */
  inspectorOpen: boolean;
  /** Focus: where the selection is, set by the canvas; the inspector card sits next to it. */
  inspectorAnchor: AnchorRect | null;
  /** Focus: the inspector card stays at the top right instead of following the selection. */
  inspectorPinned: boolean;
  boardMenu: BoardMenuState | null;
};

const TAB_PLACEMENTS: readonly Placement[] = ["sidebar-tab", "inspector-tab"];
const SINGLE_PLACEMENTS: readonly Placement[] = ["drawer", "page"];

export function isTabPlacement(placement: Placement): boolean {
  return TAB_PLACEMENTS.includes(placement);
}

/** The selected tab of a host: the one opened last, otherwise the first registered one. */
export function activeTab(panels: readonly OpenPanel[], placement: Placement): OpenPanel | null {
  const explicit = panels.find((panel) => panel.placement === placement);
  if (explicit) return explicit;
  const first = listPanels(placement)[0];
  return first ? { id: first.id, placement, params: undefined, instance: 0 } : null;
}

/** Focus: the inspector card shows for an anchor, or when one of its tabs was opened explicitly. */
export function inspectorCardVisible(state: ShellState): boolean {
  return (
    state.inspectorOpen &&
    (state.inspectorAnchor !== null ||
      state.panels.some((panel) => panel.placement === "inspector-tab"))
  );
}

let instances = 0;
const nextInstance = () => (instances += 1);

export type ShellStore = ReturnType<typeof createShellStore>;

export function createShellStore() {
  let state: ShellState = {
    panels: [],
    navOpen: false,
    inspectorOpen: false,
    inspectorAnchor: null,
    inspectorPinned: false,
    boardMenu: null,
  };
  const listeners = new Set<() => void>();

  function set(patch: Partial<ShellState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function open(def: PanelDef, params: unknown): void {
    const { placement } = def;
    if (isTabPlacement(placement)) {
      const current = activeTab(state.panels, placement);
      // Selecting the shown tab again keeps its instance (and its local state).
      const instance = current?.id === def.id ? current.instance : nextInstance();
      const others = state.panels.filter((panel) => panel.placement !== placement);
      set({
        panels: [...others, { id: def.id, placement, params, instance }],
        ...(placement === "sidebar-tab" ? { navOpen: true } : { inspectorOpen: true }),
      });
      return;
    }
    const entry: OpenPanel = { id: def.id, placement, params, instance: nextInstance() };
    if (state.panels.some((panel) => panel.id === def.id)) {
      set({ panels: state.panels.map((panel) => (panel.id === def.id ? entry : panel)) });
      return;
    }
    const kept = SINGLE_PLACEMENTS.includes(placement)
      ? state.panels.filter((panel) => panel.placement !== placement)
      : state.panels;
    set({ panels: [...kept, entry] });
  }

  function close(def: PanelDef): void {
    const panels = state.panels.filter((panel) => panel.id !== def.id);
    if (def.placement === "sidebar-tab") set({ panels, navOpen: false });
    else if (def.placement === "inspector-tab") {
      set({ panels, inspectorOpen: state.inspectorOpen && state.inspectorAnchor !== null });
    } else if (panels.length !== state.panels.length) set({ panels });
  }

  function isOpen(def: PanelDef): boolean {
    if (isTabPlacement(def.placement)) return activeTab(state.panels, def.placement)?.id === def.id;
    return state.panels.some((panel) => panel.id === def.id);
  }

  return {
    getState: () => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open,
    close,
    isOpen,
    setNavOpen: (navOpen: boolean) => {
      if (navOpen !== state.navOpen) set({ navOpen });
    },
    setInspectorOpen: (inspectorOpen: boolean) => {
      if (inspectorOpen !== state.inspectorOpen) set({ inspectorOpen });
    },
    setInspectorPinned: (inspectorPinned: boolean) => {
      if (inspectorPinned !== state.inspectorPinned) set({ inspectorPinned });
    },
    setInspectorAnchor: (anchor: AnchorRect | null): void => {
      // A new selection brings the card back; following a moving selection does not.
      const reopen = anchor !== null && state.inspectorAnchor === null;
      set({ inspectorAnchor: anchor, ...(reopen ? { inspectorOpen: true } : {}) });
    },
    openBoardMenu: (
      entries: readonly BoardMenuEntry[],
      point: { x: number; y: number },
      radial?: readonly BoardMenuItem[],
    ): void => {
      set({ boardMenu: { entries, point, radial, instance: nextInstance() } });
    },
    closeBoardMenu: (): void => {
      if (state.boardMenu) set({ boardMenu: null });
    },
  };
}

let active: ShellStore | null = null;

/** Makes a mounted shell the target of openPanel, setInspectorAnchor and openBoardMenu. */
export function activateShell(store: ShellStore): () => void {
  active = store;
  setPanelController(store);
  return () => {
    if (active !== store) return;
    active = null;
    setPanelController(null);
  };
}

export function activeShell(): ShellStore {
  if (!active) throw new Error("The shell is not mounted");
  return active;
}

/**
 * Focus: anchors the contextual inspector card to a viewport rectangle (the selection bounds);
 * null when nothing is selected. Classic ignores it (the inspector is docked).
 */
export function setInspectorAnchor(rect: AnchorRect | null): void {
  activeShell().setInspectorAnchor(rect);
}
