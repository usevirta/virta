import { useState, type SubmitEvent } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Button, Field, Icon } from "../../ui";
import { readBoards, renameBoard, sameBoards } from "./boards";
import type { ProjectDocAccessor } from "@virta/schema";

type Props = { project: ProjectDocAccessor; readOnly: boolean };

/**
 * Minimal rename of the first board, floating over the canvas until the boards list (M1-05)
 * takes over board management.
 */
export function BoardRename({ project, readOnly }: Props) {
  const boards = useYValue(project.boards.y, () => readBoards(project), sameBoards) ?? [];
  const first = boards[0];
  if (!first) return null;
  return (
    <RenameForm
      key={`${first.id}:${first.name}`}
      name={first.name}
      readOnly={readOnly}
      onRename={(name) => {
        renameBoard(project, first.id, name);
      }}
    />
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
    <form className="ed-rename" onSubmit={submit}>
      <Field
        pre={<Icon name="type" size="sm" />}
        aria-label={t("editor.boardRename.label")}
        value={draft}
        readOnly={readOnly}
        disabled={readOnly}
        maxLength={80}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
      />
      <Button type="submit" variant="primary" disabled={readOnly || next === "" || next === name}>
        {t("editor.boardRename.save")}
      </Button>
    </form>
  );
}
