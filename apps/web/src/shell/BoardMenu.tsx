import { useT } from "../i18n/hooks";
import { PointMenu, RadialMenu, type RadialItem } from "../ui";
import { radialItems } from "./context-menu";
import { useShell, useShellState } from "./shell-context";

/** Shows what openBoardMenu asked for: a context menu in Classic, the radial menu in Focus. */
export function BoardMenu() {
  const t = useT("common");
  const { store, mode } = useShell();
  const menu = useShellState((state) => state.boardMenu);
  if (!menu) return null;
  const onOpenChange = (open: boolean) => {
    if (!open) store.closeBoardMenu();
  };
  if (mode === "classic") {
    return (
      <PointMenu
        key={menu.instance}
        open
        point={menu.point}
        items={menu.entries}
        aria-label={t("shell.boardMenu")}
        onOpenChange={onOpenChange}
      />
    );
  }
  const { items, overflow } = radialItems(menu.entries, menu.radial);
  const slots: RadialItem[] = overflow
    ? [...items, { label: "", icon: "more", more: true }]
    : items;
  return (
    <RadialMenu
      key={menu.instance}
      open
      x={menu.point.x}
      y={menu.point.y}
      items={slots}
      moreItems={menu.entries}
      aria-label={t("shell.boardMenu")}
      onOpenChange={onOpenChange}
    />
  );
}
