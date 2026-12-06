import { deleteNodes, duplicateNodes, readBoardNodes, ungroupNodes } from "@virta/schema/ops";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Section } from "../../ui";
import { useLeftPanel } from "../left/left-context";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import "./right.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  nodeId: NodeId;
  readOnly?: boolean;
};

/**
 * Group section: how many items the group holds and what can be done with it as a whole
 * (ungroup, duplicate, delete), the same commands as Shift+Mod+G, Mod+D and Delete. A group has no
 * properties of its own: it is only its members.
 */
export function GroupProperties({ project, boardId, nodeId, readOnly = false }: Props) {
  const t = useT("common");
  const panel = useLeftPanel();
  const board = project.boards.at(boardId);
  const count =
    useYValue(
      board?.y ?? null,
      () => readBoardNodes(project, boardId).filter((node) => node.parentId === nodeId).length,
    ) ?? 0;
  const select = (ids: readonly NodeId[]) => {
    panel?.selection.set(ids);
  };
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="layers" size="sm" />
          {t("whiteboard.group.title")}
        </span>
      }
      aria-label={t("whiteboard.group.title")}
    >
      <p className="wb-meta">{t("whiteboard.group.count", { count })}</p>
      {readOnly ? null : (
        <div className="wb-actions">
          <Button
            size="sm"
            onClick={() => {
              const freed = ungroupNodes(project, boardId, [nodeId]);
              if (freed.length > 0) select(freed);
            }}
          >
            <Icon name="detach" size="sm" />
            {t("shortcuts.actions.edit.ungroup")}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              const copies = duplicateNodes(project, boardId, [nodeId]);
              if (copies.length > 0) select(copies);
            }}
          >
            <Icon name="duplicate" size="sm" />
            {t("shortcuts.actions.edit.duplicate")}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              const removed = (ids: readonly string[]) => {
                if (ids.includes(nodeId)) select([]);
              };
              if (panel?.deletes) {
                panel.deletes.request({ project, boardId, ids: [nodeId], onDeleted: removed });
              } else {
                removed(deleteNodes(project, boardId, [nodeId]));
              }
            }}
          >
            <Icon name="trash" size="sm" />
            {t("shortcuts.actions.edit.delete")}
          </Button>
        </div>
      )}
    </Section>
  );
}
