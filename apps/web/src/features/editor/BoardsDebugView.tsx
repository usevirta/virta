import { useState, type SubmitEvent } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Button, Field, Icon, List, Row, RowLabel, RowMeta, Text } from "../../ui";
import { readBoards, renameBoard, sameBoards } from "./boards";
import type { ProjectDocAccessor } from "@virta/schema";

type Props = { project: ProjectDocAccessor; readOnly: boolean };

/**
 * Temporary view that proves the document round-trip: it lists the boards of the synced document
 * and renames the first one. It goes away when the board canvas lands.
 */
export function BoardsDebugView({ project, readOnly }: Props) {
  const t = useT("common");
  const boards = useYValue(project.boards.y, () => readBoards(project), sameBoards) ?? [];
  const first = boards[0];

  return (
    <section className="ed-debug" aria-labelledby="ed-debug-title">
      <Text as="h2" variant="title" id="ed-debug-title">
        {t("editor.debug.title")}
      </Text>
      <p className="v-muted">{t("editor.debug.note")}</p>
      {first ? (
        <RenameForm
          key={`${first.id}:${first.name}`}
          name={first.name}
          readOnly={readOnly}
          onRename={(name) => {
            renameBoard(project, first.id, name);
          }}
        />
      ) : null}
      <List role="list" aria-label={t("editor.debug.boards")}>
        {boards.map((board) => (
          <Row key={board.id} role="listitem" icon="board">
            <RowLabel>{board.name}</RowLabel>
            <RowMeta>{board.id}</RowMeta>
          </Row>
        ))}
      </List>
      {boards.length === 0 ? <p className="v-muted">{t("editor.debug.empty")}</p> : null}
    </section>
  );
}

function RenameForm({
  name,
  readOnly,
  onRename,
}: {
  name: string;
  readOnly: boolean;
  onRename: (name: string) => void;
}) {
  const t = useT("common");
  const [draft, setDraft] = useState(name);
  const next = draft.trim();

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!readOnly && next !== "" && next !== name) onRename(next);
  }

  return (
    <form className="ed-debug__form" onSubmit={submit}>
      <Field
        pre={<Icon name="type" size="sm" />}
        aria-label={t("editor.debug.renameLabel")}
        value={draft}
        readOnly={readOnly}
        disabled={readOnly}
        maxLength={80}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
      />
      <Button type="submit" variant="primary" disabled={readOnly || next === "" || next === name}>
        {t("editor.debug.save")}
      </Button>
    </form>
  );
}
