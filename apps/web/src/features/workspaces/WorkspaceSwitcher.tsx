import { useT } from "../../i18n/hooks";
import { Icon, Menu, type MenuEntry } from "../../ui";
import type { Workspace } from "./workspace-schemas";

export type WorkspaceSwitcherProps = {
  current: Workspace;
  workspaces: readonly Workspace[];
  onSelect: (workspace: Workspace) => void;
  onRename: (() => void) | null;
  onCreate: () => void;
};

/** Workspace name with the menu that switches workspace or starts a new one. */
export function WorkspaceSwitcher({
  current,
  workspaces,
  onSelect,
  onRename,
  onCreate,
}: WorkspaceSwitcherProps) {
  const t = useT("common");
  const items: MenuEntry[] = [
    { heading: t("workspaces.switcher.heading") },
    ...workspaces.map<MenuEntry>((workspace) => ({
      label: workspace.name,
      checked: workspace.id === current.id,
      onSelect: () => {
        if (workspace.id !== current.id) onSelect(workspace);
      },
    })),
    { separator: true },
    ...(onRename ? [{ label: t("workspaces.switcher.rename"), onSelect: onRename }] : []),
    { label: t("workspaces.create.action"), icon: "plus", onSelect: onCreate },
  ];

  return (
    <Menu
      items={items}
      aria-label={t("workspaces.switcher.label")}
      trigger={
        <button type="button" className="ws-switch" aria-label={t("workspaces.switcher.label")}>
          <span className="ws-logo" aria-hidden="true">
            {Array.from(current.name)[0]?.toUpperCase()}
          </span>
          <span className="ws-switch__text">
            <span className="ws-switch__name">{current.name}</span>
            <span className="v-micro">
              {current.memberCount === undefined
                ? t(`workspaces.role.${current.role}`)
                : t("projects.members", { count: current.memberCount })}
            </span>
          </span>
          <Icon name="chevD" />
        </button>
      }
    />
  );
}
