import type { IconName } from "../../ui";

export type ToolId =
  | "select"
  | "hand"
  | "frame"
  | "section"
  | "rect"
  | "ellipse"
  | "diamond"
  | "triangle"
  | "line"
  | "text"
  | "sticky"
  | "wire"
  | "connector"
  | "pen"
  | "image"
  | "comment";

export type ToolDef = {
  id: ToolId;
  icon: IconName;
  /** Single-key shortcut (Figma bindings; sticky, connector and image follow the mock). */
  key?: string;
  /** Tools of the same group share one toolbar button with a picker. */
  group?: "shape";
  /** Tools whose behaviour has not landed yet are registered but disabled. */
  enabled: boolean;
};

/** Toolbar order. Select and hand work now; the creation tools arrive with their node types. */
export const TOOLS: readonly ToolDef[] = [
  { id: "select", icon: "select", key: "v", enabled: true },
  { id: "hand", icon: "hand", key: "h", enabled: true },
  { id: "frame", icon: "frame", key: "f", enabled: false },
  { id: "section", icon: "section", key: "s", enabled: false },
  { id: "rect", icon: "rect", key: "r", group: "shape", enabled: false },
  { id: "ellipse", icon: "ellipse", key: "o", group: "shape", enabled: false },
  { id: "diamond", icon: "diamond", key: "d", group: "shape", enabled: false },
  { id: "triangle", icon: "triangle", group: "shape", enabled: false },
  { id: "line", icon: "minus", key: "l", group: "shape", enabled: false },
  { id: "text", icon: "text", key: "t", enabled: false },
  { id: "sticky", icon: "sticky", key: "n", enabled: false },
  { id: "wire", icon: "wireframe", key: "w", enabled: false },
  { id: "connector", icon: "connector", key: "x", enabled: false },
  { id: "pen", icon: "pen", key: "p", enabled: false },
  { id: "image", icon: "image", key: "m", enabled: false },
  { id: "comment", icon: "comment", key: "c", enabled: false },
];

export function toolDef(id: ToolId): ToolDef {
  const def = TOOLS.find((tool) => tool.id === id);
  if (!def) throw new Error(`Unknown tool "${id}"`);
  return def;
}

export type ToolStore = {
  getSnapshot: () => ToolId;
  subscribe: (listener: () => void) => () => void;
  /** Activates a tool; a disabled one is refused. Returns whether the tool is now active. */
  set: (id: ToolId) => boolean;
  /** Back to the select tool. */
  reset: () => void;
  /** The shape the shapes button shows and activates: the last one used. */
  getLastShape: () => ToolId;
};

/**
 * The active tool of the editor. Local view state, never in the document. The snapshot is a
 * plain id, so it fits `useSyncExternalStore`.
 */
export function createToolStore(initial: ToolId = "select"): ToolStore {
  let active = initial;
  let lastShape: ToolId = "rect";
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    getSnapshot: () => active,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(id) {
      const def = toolDef(id);
      if (!def.enabled) return false;
      if (def.group === "shape") lastShape = id;
      if (active !== id || def.group === "shape") {
        active = id;
        emit();
      }
      return true;
    },
    reset() {
      if (active === "select") return;
      active = "select";
      emit();
    },
    getLastShape: () => lastShape,
  };
}
