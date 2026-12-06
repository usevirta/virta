import {
  setWhiteboardFields,
  STICKY_COLORS,
  stickyColorOf,
  type StickyColor,
} from "@virta/schema/ops";
import { initialsOf } from "../../app/layout/initials";
import { useAuthor } from "../../canvas/whiteboard/author";
import { stickyFill } from "../../canvas/whiteboard/nodes/Sticky";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Avatar, Icon, Section, SwatchPicker } from "../../ui";
import { NodeTextField } from "./NodeTextField";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import type * as Y from "yjs";
import "./right.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  nodeId: NodeId;
  /** Viewers read the properties but cannot change them. */
  readOnly?: boolean;
};

const nodeOf = (project: ProjectDocAccessor, boardId: BoardId, id: NodeId) =>
  project.boards.at(boardId)?.record("nodes")?.at(id)?.y ?? null;

const field = (node: Y.Map<unknown> | null, key: string): unknown => node?.get(key);

/**
 * Sticky note section (mock: inspector "Sticky note"): the fixed palette, the text and the author.
 * Each change is one undoable user transaction, merged field by field with collaborators.
 */
export function StickyProperties({ project, boardId, nodeId, readOnly = false }: Props) {
  const t = useT("common");
  const node = nodeOf(project, boardId, nodeId);
  const color = useYValue(node, () => stickyColorOf(field(node, "color"))) ?? null;
  const authorId = useYValue(node, () => {
    const author = field(node, "author");
    return typeof author === "string" ? author : undefined;
  });
  const author = useAuthor(authorId);
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="sticky" size="sm" />
          {t("whiteboard.sticky.title")}
        </span>
      }
      aria-label={t("whiteboard.sticky.title")}
    >
      <SwatchPicker<StickyColor>
        aria-label={t("whiteboard.sticky.color")}
        value={color}
        disabled={readOnly}
        options={STICKY_COLORS.map((value) => ({
          value,
          color: stickyFill(value),
          label: t(`whiteboard.sticky.colors.${value}`),
        }))}
        onValueChange={(value) => {
          setWhiteboardFields(project, boardId, nodeId, { color: value });
        }}
      />
      <NodeTextField
        project={project}
        boardId={boardId}
        nodeId={nodeId}
        label={t("whiteboard.text")}
        readOnly={readOnly}
      />
      {author ? (
        <p className="wb-meta" aria-label={t("whiteboard.sticky.author", { name: author.name })}>
          <Avatar
            name={author.name}
            initials={initialsOf(author.name, "")}
            color={author.color === "agent" ? undefined : author.color}
            agent={author.kind === "agent"}
            size="sm"
          />
          <span>{author.name}</span>
        </p>
      ) : null}
    </Section>
  );
}
