import { useSyncExternalStore } from "react";
import { useShortcuts } from "../../shortcuts/useShortcut";
import { TOOLS, toolDef, type ToolId, type ToolStore } from "./tool-store";
import type { Shortcut } from "../../shortcuts/registry";

export function useActiveTool(store: ToolStore): ToolId {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/**
 * Binds the tool keys (V, H, F, ...) and Esc back to select. Disabled tools keep their binding,
 * so the help lists them, but the key does nothing until the tool lands.
 */
export function useToolShortcuts(store: ToolStore): void {
  const shortcuts: Shortcut[] = [
    ...TOOLS.flatMap((tool, index): Shortcut[] =>
      tool.key === undefined
        ? []
        : [
            {
              id: `tool.${tool.id}`,
              combo: tool.key,
              group: "tools",
              labelKey: `tool.${tool.id}`,
              order: index,
              when: () => toolDef(tool.id).enabled,
              run: () => {
                store.set(tool.id);
              },
            },
          ],
    ),
    {
      id: "tool.exit",
      combo: "escape",
      group: "tools",
      labelKey: "tool.exit",
      order: TOOLS.length,
      when: () => store.getSnapshot() !== "select",
      run: () => {
        store.reset();
      },
    },
  ];
  useShortcuts(shortcuts);
}
