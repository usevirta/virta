import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { registryVersion, subscribeRegistry } from "./panels/registry";
import type { ShellState, ShellStore } from "./shell-store";
import type { UiMode } from "./ui-prefs";
import type { MenuEntry } from "../ui";

export type BoardRef = { id: string; name: string };

export type ShellProps = {
  /** Accessible name of the whole editor region. */
  "aria-label": string;
  workspace: { name: string; href: string } | null;
  projectName: string;
  boards: readonly BoardRef[];
  boardId: string | null;
  onBoardChange?: (id: string) => void;
  /** Main menu sections owned by the app: workspace, project and account entries. */
  menu?: {
    workspace?: readonly MenuEntry[];
    project?: readonly MenuEntry[];
    account?: readonly MenuEntry[];
  };
  /** Save indicator. */
  saveStatus?: ReactNode;
  /** Slots filled by later features; they render nothing until then. */
  notifications?: ReactNode;
  presence?: ReactNode;
  tools?: ReactNode;
  zoom?: ReactNode;
  /** Top of the sidebar (Classic) and of the navigation card (Focus). */
  boardsList?: ReactNode;
  /** Present and Share stay disabled until their features provide a handler. */
  onPresent?: () => void;
  onShare?: () => void;
  /** The canvas: one element for the life of the shell, never remounted by a mode switch. */
  children: ReactNode;
};

/** The element a tab placement renders into; hosts attach it wherever the current mode shows it. */
export type TabNodes = Record<"sidebar-tab" | "inspector-tab", HTMLDivElement>;

export type ShellContextValue = {
  store: ShellStore;
  mode: UiMode;
  /** Small screens temporarily replace the saved editor layout with board browsing. */
  compact: boolean;
  /** Switches mode and keeps the canvas content where it was on screen. */
  setMode: (mode: UiMode) => void;
  /** Notified with the canvas offset change after a mode switch, to keep the camera in place. */
  onCanvasShift: (listener: (shift: { dx: number; dy: number }) => void) => () => void;
  tabNodes: TabNodes;
  /** What the app passed to the Shell (slots, menus, boards). */
  config: Omit<ShellProps, "children">;
};

export const ShellContext = createContext<ShellContextValue | null>(null);

export function useShell(): ShellContextValue {
  const value = useContext(ShellContext);
  if (!value) throw new Error("useShell must be used inside the Shell");
  return value;
}

/** Subscribes to one slice of the shell state; the selector must return a stable value. */
export function useShellState<T>(selector: (state: ShellState) => T): T {
  const { store } = useShell();
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}

/** Re-renders when panels are defined, so tab lists include panels registered later. */
export function usePanelRegistry(): number {
  return useSyncExternalStore(subscribeRegistry, registryVersion);
}
