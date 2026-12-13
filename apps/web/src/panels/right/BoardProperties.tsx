import { readBoardNodes, renameBoard } from "@virta/schema/ops";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Icon, Prop, Section } from "../../ui";
import { TextField } from "./PageProperties";
import type { BoardId, ProjectDocAccessor } from "@virta/schema";
import "./right.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  readOnly?: boolean;
};

/** Name and contents of the board, shown while nothing is selected (mock: Board section). */
export function BoardProperties({ project, boardId, readOnly = false }: Props) {
  const t = useT("common");
  const board = project.boards.at(boardId);
  const name = useYValue(board?.y ?? null, () => {
    const value = board?.get("name");
    return typeof value === "string" ? value : "";
  });
  const counts = useYValue(
    board?.y ?? null,
    () => {
      const nodes = readBoardNodes(project, boardId);
      return {
        frames: nodes.filter((node) => node.box.type === "frame").length,
        stickies: nodes.filter((node) => node.box.type === "sticky").length,
      };
    },
    (a, b) => a.frames === b.frames && a.stickies === b.stickies,
  );
  if (!board || name === undefined) return null;
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="board" size="sm" />
          {t("boardProps.section")}
        </span>
      }
      aria-label={t("boardProps.section")}
    >
      <Prop label={t("boardProps.name")}>
        <TextField
          label={t("boardProps.name")}
          value={name}
          disabled={readOnly}
          onCommit={(next) => {
            if (next.trim() !== "") renameBoard(project, boardId, next);
          }}
        />
      </Prop>
      <Prop label={t("boardProps.contents")}>
        <span>
          {t("boardProps.frames", { count: counts?.frames ?? 0 })}
          {" · "}
          {t("boardProps.stickies", { count: counts?.stickies ?? 0 })}
        </span>
      </Prop>
    </Section>
  );
}
