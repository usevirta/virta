import {
  createStartingPoint,
  deleteStartingPoint,
  readStartingPoints,
  renameStartingPoint,
  reorderStartingPoint,
  setStartingPointDescription,
} from "@virta/schema/ops";
import { useState, type KeyboardEvent } from "react";
import { frameTitle } from "../../../canvas/prototype/flow-labels";
import { useYValue } from "../../../collab/useYValue";
import { useT } from "../../../i18n/hooks";
import {
  Button,
  ContextMenu,
  Icon,
  Input,
  List,
  Prop,
  Row,
  RowEnd,
  RowLabel,
  RowMeta,
  Section,
  Textarea,
  Toggle,
  type MenuEntry,
} from "../../../ui";
import { InlineName } from "../../left/InlineName";
import type { PresentTarget } from "../../../canvas/prototype/prototype-store";
import type { BoardId, NodeId, ProjectDocAccessor, StartId, StartingPoint } from "@virta/schema";
import "../../left/left.css";
import "./prototype-panel.css";

type Common = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  /** Viewers see the starting points but cannot change them. */
  readOnly: boolean;
  /** Starts the prototype viewer; the Present buttons stay disabled without it. */
  onPresent: ((target: PresentTarget) => void) | null;
};

type Entry = StartingPoint & { frame: string | null };

const sameJson = <T,>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);

function useStartingPoints(project: ProjectDocAccessor, boardId: BoardId): Entry[] {
  const board = project.boards.at(boardId);
  return (
    useYValue(
      board?.y ?? null,
      () =>
        readStartingPoints(project, boardId).map((start) => ({
          ...start,
          frame: frameTitle(project, boardId, start.frameId),
        })),
      sameJson,
    ) ?? []
  );
}

/**
 * The starting points of the board (06 · Prototype mode, mock "Flows" section): each one opens the
 * prototype on its frame. Rename with a double click, F2 or the context menu, reorder with
 * Alt+Up/Down or the menu, delete from the menu.
 */
export function StartingPointsList({ project, boardId, readOnly, onPresent }: Common) {
  const t = useT("common");
  const starts = useStartingPoints(project, boardId);
  const [renaming, setRenaming] = useState<string | null>(null);

  const move = (start: Entry, index: number) => {
    reorderStartingPoint(project, boardId, start.id, index);
  };
  const onKeyDown = (event: KeyboardEvent, start: Entry, index: number) => {
    if (readOnly) return;
    if (event.key === "F2") {
      event.preventDefault();
      setRenaming(start.id);
    } else if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      move(start, index + (event.key === "ArrowUp" ? -1 : 1));
    }
  };

  return (
    <Section
      title={
        <span className="pp-title">
          <Icon name="flow" size="sm" />
          {t("prototype.starts.flows")}
        </span>
      }
      aria-label={t("prototype.starts.flows")}
    >
      {starts.length === 0 ? (
        <p className="v-muted pp-text">{t("prototype.starts.empty")}</p>
      ) : (
        <List aria-label={t("prototype.starts.title")}>
          {starts.map((start, index) => {
            const entries: MenuEntry[] = [
              {
                label: t("prototype.starts.rename"),
                icon: "type",
                disabled: readOnly,
                onSelect: () => {
                  setRenaming(start.id);
                },
              },
              {
                label: t("prototype.starts.moveUp"),
                icon: "arrowUp",
                disabled: readOnly || index === 0,
                onSelect: () => {
                  move(start, index - 1);
                },
              },
              {
                label: t("prototype.starts.moveDown"),
                icon: "arrowDown",
                disabled: readOnly || index === starts.length - 1,
                onSelect: () => {
                  move(start, index + 1);
                },
              },
              { separator: true },
              {
                label: t("prototype.starts.delete"),
                icon: "trash",
                danger: true,
                disabled: readOnly,
                onSelect: () => {
                  deleteStartingPoint(project, boardId, start.id);
                },
              },
            ];
            return (
              <ContextMenu key={start.id} items={entries} aria-label={start.name}>
                <Row icon="play" className="pp-start" data-start-id={start.id}>
                  {renaming === start.id ? (
                    <InlineName
                      value={start.name}
                      label={t("prototype.starts.nameLabel")}
                      onCommit={(name) => {
                        renameStartingPoint(project, boardId, start.id, name);
                        setRenaming(null);
                      }}
                      onCancel={() => {
                        setRenaming(null);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="lt-main"
                      title={start.description}
                      onDoubleClick={() => {
                        if (!readOnly) setRenaming(start.id);
                      }}
                      onKeyDown={(event) => {
                        onKeyDown(event, start, index);
                      }}
                    >
                      <RowLabel>{start.name}</RowLabel>
                      <RowMeta>{start.frame ?? t("prototype.missingFrame")}</RowMeta>
                    </button>
                  )}
                  <RowEnd>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!onPresent || start.frame === null}
                      onClick={() => {
                        onPresent?.({ frameId: start.frameId, startId: start.id });
                      }}
                    >
                      {t("prototype.present")}
                    </Button>
                  </RowEnd>
                </Row>
              </ContextMenu>
            );
          })}
        </List>
      )}
      {readOnly ? null : <p className="v-micro pp-text">{t("prototype.starts.hint")}</p>}
    </Section>
  );
}

/**
 * The "Flow starting point" section of a selected frame (mock prototype.js): a switch that adds or
 * removes the frame's starting point, and its name and description.
 */
export function FrameStartingPoint({
  project,
  boardId,
  frameId,
  readOnly,
}: Omit<Common, "onPresent"> & { frameId: NodeId }) {
  const t = useT("common");
  const start = useStartingPoints(project, boardId).find((entry) => entry.frameId === frameId);
  return (
    <Section
      title={
        <span className="pp-title">
          <Icon name="flow" size="sm" />
          {t("prototype.starts.frameTitle")}
        </span>
      }
      aria-label={t("prototype.starts.frameTitle")}
    >
      <div className="pp-toggle">
        <span className="pp-toggle__label">
          <Icon name="play" size="sm" />
          {t("prototype.starts.startHere")}
        </span>
        <Toggle
          label={t("prototype.starts.startHere")}
          checked={start !== undefined}
          disabled={readOnly}
          onChange={(event) => {
            if (event.target.checked) {
              createStartingPoint(project, boardId, { frameId });
              return;
            }
            for (const entry of readStartingPoints(project, boardId)) {
              if (entry.frameId === frameId) deleteStartingPoint(project, boardId, entry.id);
            }
          }}
        />
      </div>
      {start ? (
        <StartFields
          key={start.id}
          project={project}
          boardId={boardId}
          start={start}
          readOnly={readOnly}
        />
      ) : null}
    </Section>
  );
}

/** Name and description of a starting point, written when the field is left or on Enter. */
function StartFields({
  project,
  boardId,
  start,
  readOnly,
}: Omit<Common, "onPresent"> & { start: Entry }) {
  const t = useT("common");
  const [name, setName] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const id: StartId = start.id;
  const commitName = () => {
    if (name !== null) renameStartingPoint(project, boardId, id, name);
    setName(null);
  };
  const commitDescription = () => {
    if (description !== null) setStartingPointDescription(project, boardId, id, description);
    setDescription(null);
  };
  return (
    <>
      <Prop label={t("prototype.starts.name")} htmlFor={`start-name-${id}`}>
        <Input
          id={`start-name-${id}`}
          size="sm"
          value={name ?? start.name}
          disabled={readOnly}
          onChange={(event) => {
            setName(event.target.value);
          }}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === "Enter") commitName();
            if (event.key === "Escape") setName(null);
          }}
        />
      </Prop>
      <Prop label={t("prototype.starts.description")} htmlFor={`start-description-${id}`}>
        <Textarea
          id={`start-description-${id}`}
          className="pp-description"
          rows={2}
          value={description ?? start.description ?? ""}
          placeholder={t("prototype.starts.descriptionPlaceholder")}
          disabled={readOnly}
          onChange={(event) => {
            setDescription(event.target.value);
          }}
          onBlur={commitDescription}
        />
      </Prop>
    </>
  );
}
