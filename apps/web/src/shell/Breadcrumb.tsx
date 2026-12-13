import { Link } from "react-router";
import { useT } from "../i18n/hooks";
import { Icon, Menu, Tooltip, type MenuEntry } from "../ui";
import { useShell } from "./shell-context";

/** Workspace / project / board; the board opens the boards menu. */
export function Breadcrumb() {
  const t = useT("common");
  const { config } = useShell();
  const board = config.boards.find((candidate) => candidate.id === config.boardId);
  const items: MenuEntry[] = [
    { heading: t("shell.boards.title") },
    ...config.boards.map((candidate) => ({
      label: candidate.name,
      checked: candidate.id === config.boardId,
      onSelect: () => config.onBoardChange?.(candidate.id),
    })),
  ];
  return (
    <nav className="v-crumb" aria-label={t("shell.breadcrumb")}>
      {config.workspace ? (
        <>
          <Tooltip content={t("shell.allProjects")} placement="bottom">
            <Link
              to={config.workspace.href}
              className="v-crumb__ws"
              aria-label={t("projects.backTo", { name: config.workspace.name })}
            >
              {config.workspace.name}
            </Link>
          </Tooltip>
          <span className="v-crumb__sep" aria-hidden="true">
            /
          </span>
        </>
      ) : null}
      <h1 className="v-crumb__proj" title={config.projectName}>
        {config.projectName}
      </h1>
      {board ? (
        <>
          <span className="v-crumb__sep" aria-hidden="true">
            /
          </span>
          <Menu
            items={items}
            aria-label={t("shell.boards.title")}
            trigger={
              <button type="button" className="v-crumb__board">
                <span className="v-ellipsis" title={board.name}>
                  {board.name}
                </span>
                <Icon name="chevD" size="sm" />
              </button>
            }
          />
        </>
      ) : null}
    </nav>
  );
}
