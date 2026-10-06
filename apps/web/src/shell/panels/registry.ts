import type { IconName } from "../../ui";
import type { UiMode } from "../ui-prefs";
import type { ComponentType } from "react";

/** Where a panel lives; the shell decides the concrete host per mode (16 · Panel placement). */
export type Placement = "modal" | "drawer" | "sidebar-tab" | "inspector-tab" | "page";
export const PLACEMENTS: readonly Placement[] = [
  "modal",
  "drawer",
  "sidebar-tab",
  "inspector-tab",
  "page",
];

export type PanelProps<P = unknown> = {
  /** What `openPanel(id, params)` was called with; undefined for a tab shown by default. */
  params: P | undefined;
  placement: Placement;
  /** Current interface mode: the same component instance is kept across a mode switch. */
  mode: UiMode;
  close: () => void;
};

export type PanelDef<P = unknown> = {
  /** Stable id such as `export.dialog`, used by openPanel and links. */
  id: string;
  /** i18n key (common namespace) of the title: dialog and drawer heading, tab label. */
  titleKey: string;
  icon: IconName;
  placement: Placement;
  /** Width of modals and drawers. */
  size?: "sm" | "md" | "lg" | "xl";
  /** Order of the tabs, ascending. */
  order?: number;
  /** The panel draws its own heading (modal and drawer). */
  chromeless?: boolean;
  component: ComponentType<PanelProps<P>>;
};

/** Implemented by the mounted shell: it owns which panels are open. */
export type PanelController = {
  open: (def: PanelDef, params: unknown) => void;
  close: (def: PanelDef) => void;
  isOpen: (def: PanelDef) => boolean;
};

const definitions = new Map<string, PanelDef>();
const listeners = new Set<() => void>();
let version = 0;
let controller: PanelController | null = null;

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** Registers a panel once; registering the same id again replaces the definition. */
export function definePanel<P>(def: PanelDef<P>): PanelDef<P> {
  definitions.set(def.id, def as PanelDef);
  changed();
  return def;
}

export function getPanel(id: string): PanelDef | undefined {
  return definitions.get(id);
}

/** Panels of one placement in tab order. */
export function listPanels(placement: Placement): PanelDef[] {
  return [...definitions.values()]
    .filter((def) => def.placement === placement)
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
}

/** For useSyncExternalStore: re-render tab lists when panels are defined. */
export function subscribeRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registryVersion(): number {
  return version;
}

/** Called by the shell when it mounts (and with null when it unmounts). */
export function setPanelController(next: PanelController | null): void {
  controller = next;
}

function definition(id: string): PanelDef {
  const def = definitions.get(id);
  if (!def) throw new Error(`Unknown panel "${id}"`);
  return def;
}

function requireController(): PanelController {
  if (!controller) throw new Error("Panels can only be opened while the shell is mounted");
  return controller;
}

/** Opens a panel in its placement; opening an open overlay again restarts it with new params. */
export function openPanel(id: string, params?: unknown): void {
  requireController().open(definition(id), params);
}

export function closePanel(id: string): void {
  requireController().close(definition(id));
}

/** Overlays: currently shown. Tabs: the selected tab of their host. */
export function isPanelOpen(id: string): boolean {
  const def = definitions.get(id);
  return def !== undefined && controller !== null && controller.isOpen(def);
}
