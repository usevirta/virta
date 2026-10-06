import { useT } from "../../i18n/hooks";
import { List, Row, RowLabel } from "../../ui";
import type { BoardSummary } from "./boards";

type Props = {
  boards: readonly BoardSummary[];
  currentId: string | null;
  onSelect: (id: string) => void;
};

/** Boards of the project at the top of the sidebar (Classic) and of the navigation card (Focus). */
export function BoardsList({ boards, currentId, onSelect }: Props) {
  const t = useT("common");
  return (
    <>
      <h2 className="sb-h">{t("shell.boards.title")}</h2>
      <List aria-label={t("shell.boards.title")}>
        {boards.map((board) => (
          <Row
            as="button"
            key={board.id}
            icon="board"
            active={board.id === currentId}
            aria-current={board.id === currentId ? "true" : undefined}
            onClick={() => {
              onSelect(board.id);
            }}
          >
            <RowLabel>{board.name}</RowLabel>
          </Row>
        ))}
      </List>
    </>
  );
}
