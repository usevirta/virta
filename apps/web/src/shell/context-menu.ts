import { RADIAL_MAX_ITEMS, type RadialItem } from "../ui";
import { activeShell, type BoardMenuEntry, type BoardMenuItem } from "./shell-store";

export type { BoardMenuEntry, BoardMenuItem };

/**
 * Context-menu dispatcher of the board: Classic shows a context menu at the point, Focus the radial
 * menu with the same actions (the full list behind "More" when they do not fit).
 */
export function openBoardMenu(
  entries: readonly BoardMenuEntry[],
  point: { x: number; y: number },
  radial?: readonly BoardMenuItem[],
): void {
  activeShell().openBoardMenu(entries, point, radial);
}

export function closeBoardMenu(): void {
  activeShell().closeBoardMenu();
}

export function isBoardAction(entry: BoardMenuEntry): entry is BoardMenuItem {
  return !("separator" in entry) && !("heading" in entry);
}

/**
 * Radial slots for a menu: plain actions in order. When some entry cannot be shown (more actions
 * than slots, or a submenu), the last slot becomes "More" and opens the full menu.
 */
export function radialItems(
  entries: readonly BoardMenuEntry[],
  radial?: readonly BoardMenuItem[],
): {
  items: RadialItem[];
  overflow: boolean;
} {
  const items = radial ?? entries.filter(isBoardAction);
  const actions = items.filter((item) => !item.items && !item.disabled);
  const overflow = !!radial || actions.length !== items.length || actions.length > RADIAL_MAX_ITEMS;
  const shown = overflow ? actions.slice(0, RADIAL_MAX_ITEMS - 1) : actions;
  return {
    items: shown.map((item) => ({
      label: item.radialLabel ?? item.label,
      icon: item.icon,
      danger: item.danger,
      onSelect: item.onSelect,
    })),
    overflow,
  };
}
