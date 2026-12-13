import { tallyVotes } from "@virta/schema";
import {
  moveNode,
  resizeNode,
  readNodeBox,
  MAX_COORD,
  MAX_SIZE,
  CONNECTOR_CAPS,
  CONNECTOR_STYLES,
  readConnectorView,
  renameNode,
  SECTION_COLORS,
  sectionColorOf,
  SHAPE_KINDS,
  setWhiteboardFields,
  STICKY_COLORS,
  stickyColorOf,
  type ConnectorCap,
  type ConnectorStyle,
  type ConnectorView,
  type SectionColor,
  type ShapeKind,
  type StickyColor,
} from "@virta/schema/ops";
import { useContext, useState } from "react";
import { initialsOf } from "../../app/layout/initials";
import { sectionFill } from "../../canvas/containers/Section";
import { useAuthor } from "../../canvas/whiteboard/author";
import { readPen } from "../../canvas/whiteboard/nodes/Freehand";
import { readShapeView, type ShapeView } from "../../canvas/whiteboard/nodes/Shape";
import { stickyFill } from "../../canvas/whiteboard/nodes/Sticky";
import { readTextView } from "../../canvas/whiteboard/nodes/Text";
import { ShapeSemanticMenu } from "../../canvas/whiteboard/ShapeSemanticMenu";
import { useYValue } from "../../collab/useYValue";
import { ComponentBlock } from "../../features/wireframe/ComponentBlock";
import { LayoutPanel } from "../../features/wireframe/LayoutPanel";
import { ScreenPanel, LinkPanel } from "../../features/wireframe/ScreenPanel";
import { WireframePanel } from "../../features/wireframe/WireframePanel";
import {
  VOTING,
  WorkshopContext,
  useVoting,
  type Workshop,
} from "../../features/workshop/workshop";
import { useT } from "../../i18n/hooks";
import { openPanel } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  Spacer,
  Avatar,
  Icon,
  Input,
  Prop,
  Section,
  Segmented,
  SwatchPicker,
  Toggle,
} from "../../ui";
import { InspectorSection } from "./InspectorSections";
import { NodeTextField } from "./NodeTextField";
import { NumberField } from "./NumberField";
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

const POSITION_FIELDS = ["x", "y", "w", "h"] as const;

function StickyVotes({ workshop, nodeId }: { workshop: Workshop; nodeId: NodeId }) {
  const t = useT();
  const session = useVoting(workshop.board);
  const tally = session && tallyVotes(session);
  const count = session?.active
    ? workshop.editor
      ? (tally?.votes[nodeId]?.[workshop.editor] ?? 0)
      : 0
    : (tally?.totals.get(nodeId) ?? 0);
  return (
    <Badge>
      <Icon name="vote" />
      {t("inspector.votes", { count })}
    </Badge>
  );
}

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
  const workshop = useContext(WorkshopContext);
  const box = useYValue(
    node,
    () => (node ? readNodeBox(node) : null),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const locked = useYValue(node, () => node?.get("locked") === true);
  const disabled = readOnly || locked;

  return (
    <>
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
        <div className="wb-meta wb-sticky-meta">
          {author ? (
            <span
              className="wb-author"
              aria-label={t("whiteboard.sticky.author", { name: author.name })}
            >
              <Avatar
                name={author.name}
                initials={initialsOf(author.name, "")}
                color={author.color === "agent" ? undefined : author.color}
                agent={author.kind === "agent"}
                size="sm"
              />
              <span>{author.name}</span>
            </span>
          ) : null}
          <Spacer />
          {workshop && <StickyVotes workshop={workshop} nodeId={nodeId} />}
        </div>
        {workshop && (
          <Button
            block
            size="sm"
            disabled={readOnly || !workshop.editor}
            onClick={() => openPanel(VOTING)}
          >
            <Icon name="vote" />
            {t("inspector.vote")}
          </Button>
        )}
      </Section>
      {box && (
        <InspectorSection title={t("inspector.position")} icon="select">
          <div className="fp-grid" key={nodeId}>
            {POSITION_FIELDS.map((key) => (
              <NumberField
                key={key}
                pre={key.toUpperCase()}
                label={t(`frameProps.${key === "w" ? "width" : key === "h" ? "height" : key}`)}
                value={Math.round(box[key])}
                disabled={disabled}
                onCommit={(value) => {
                  if (disabled || value === null || !node) return;
                  const current = readNodeBox(node);
                  if (!current) return;
                  if (key === "x" || key === "y") {
                    if (Math.abs(value) <= MAX_COORD)
                      moveNode(project, boardId, nodeId, {
                        x: current.x,
                        y: current.y,
                        [key]: value,
                      });
                  } else if (value > 0 && value <= MAX_SIZE)
                    resizeNode(project, boardId, nodeId, { ...current, [key]: value });
                }}
              />
            ))}
          </div>
        </InspectorSection>
      )}
    </>
  );
}

type Align = "left" | "center" | "right";
const ALIGNS: readonly Align[] = ["left", "center", "right"];
const ALIGN_ICONS = { left: "textLeft", center: "textCenter", right: "textRight" } as const;

/** Text section (mock: inspector "Text"): the text, its size and alignment. */
export function TextProperties({ project, boardId, nodeId, readOnly = false }: Props) {
  const t = useT("common");
  const node = nodeOf(project, boardId, nodeId);
  const fontSize = useYValue(node, () => (node ? readTextView(node).fontSize : null)) ?? null;
  const align = useYValue(node, () => (node ? readTextView(node).align : "left")) ?? "left";
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="text" size="sm" />
          {t("whiteboard.textNode.title")}
        </span>
      }
      aria-label={t("whiteboard.textNode.title")}
    >
      <NodeTextField
        project={project}
        boardId={boardId}
        nodeId={nodeId}
        label={t("whiteboard.text")}
        rows={2}
        readOnly={readOnly}
      />
      <div className="fp-grid wb-props-row">
        <NumberField
          pre={<Icon name="type" size="sm" />}
          px
          label={t("whiteboard.textNode.size")}
          value={fontSize === null ? null : Math.round(fontSize)}
          disabled={readOnly}
          onCommit={(value) => {
            if (value !== null) setWhiteboardFields(project, boardId, nodeId, { fontSize: value });
          }}
        />
        <Segmented<Align>
          block
          aria-label={t("whiteboard.textNode.align")}
          value={align}
          options={ALIGNS.map((value) => ({
            value,
            label: t(`whiteboard.textNode.aligns.${value}`),
            icon: ALIGN_ICONS[value],
            iconOnly: true,
          }))}
          onValueChange={(value) => {
            if (!readOnly) setWhiteboardFields(project, boardId, nodeId, { align: value });
          }}
        />
      </div>
    </Section>
  );
}

/** Fills and strokes offered for shapes (mock: inspector "Shape"); board content, both themes. */
const SHAPE_FILLS = [
  ["white", "#FFFFFF"],
  ["lavender", "#E7E2FF"],
  ["mint", "#DDF3E9"],
  ["sand", "#FFF1D6"],
  ["rose", "#FDE2E4"],
  ["ink", "#16191E"],
] as const;
const SHAPE_STROKES = [
  ["gray", "#9AA1AC"],
  ["violet", "#5B3DF5"],
  ["green", "#0F9D6E"],
  ["amber", "#B54708"],
  ["magenta", "#D33A82"],
  ["ink", "#16191E"],
] as const;

const sameShapeView = (a: ShapeView | null, b: ShapeView | null) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Shape section (mock: inspector "Shape"): the kind (the triangle comes from the spec), fill,
 * stroke, stroke width, corner radius of rectangles and the text inside.
 */
export function ShapeProperties({ project, boardId, nodeId, readOnly = false }: Props) {
  const t = useT("common");
  const node = nodeOf(project, boardId, nodeId);
  const screen = useYValue(node, () => node?.has("screen"));
  const view = useYValue(node, () => (node ? readShapeView(node) : null), sameShapeView) ?? null;
  if (!view) return null;
  const set = (patch: Parameters<typeof setWhiteboardFields>[3]) => {
    if (!readOnly) setWhiteboardFields(project, boardId, nodeId, patch);
  };
  const swatches = (list: typeof SHAPE_FILLS | typeof SHAPE_STROKES, current: string) => ({
    value: list.find(([, color]) => color.toLowerCase() === current.toLowerCase())?.[1] ?? null,
    options: list.map(([name, color]) => ({
      value: color,
      color,
      label: t(`whiteboard.shape.colors.${name}`),
    })),
  });
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name={view.shape} size="sm" />
          {t("whiteboard.shape.title")}
        </span>
      }
      aria-label={t("whiteboard.shape.title")}
    >
      <Segmented<ShapeKind>
        disabled={readOnly || !!screen}
        block
        aria-label={t("whiteboard.shape.kind")}
        value={view.shape}
        options={SHAPE_KINDS.map((value) => ({
          value,
          label: t(`canvas.tools.${value}`),
          icon: value,
          iconOnly: true,
        }))}
        onValueChange={(value) => {
          set({ shape: value });
        }}
      />
      <p className="wb-label">{t("whiteboard.shape.fill")}</p>
      <SwatchPicker
        aria-label={t("whiteboard.shape.fill")}
        disabled={readOnly}
        {...swatches(SHAPE_FILLS, view.fill)}
        onValueChange={(value) => {
          set({ fill: value });
        }}
      />
      <p className="wb-label">{t("whiteboard.shape.stroke")}</p>
      <SwatchPicker
        aria-label={t("whiteboard.shape.stroke")}
        disabled={readOnly}
        {...swatches(SHAPE_STROKES, view.stroke)}
        onValueChange={(value) => {
          set({ stroke: value });
        }}
      />
      <div className="fp-grid">
        <NumberField
          pre={<Icon name="border" size="sm" />}
          px
          label={t("whiteboard.shape.strokeWidth")}
          value={view.strokeWidth}
          disabled={readOnly}
          onCommit={(value) => {
            if (value !== null) set({ strokeWidth: value });
          }}
        />
        {view.shape === "rect" ? (
          <NumberField
            pre={<Icon name="radius" size="sm" />}
            px
            label={t("whiteboard.shape.radius")}
            value={view.radius}
            disabled={readOnly}
            onCommit={(value) => {
              if (value !== null) set({ radius: value });
            }}
          />
        ) : null}
      </div>
      <Prop label={t("whiteboard.text")}>
        <NodeTextField
          project={project}
          boardId={boardId}
          nodeId={nodeId}
          label={t("whiteboard.shape.text")}
          rows={2}
          readOnly={readOnly}
        />
      </Prop>
      <ShapeSemanticMenu project={project} boardId={boardId} nodeId={nodeId} readOnly={readOnly} />
      <ComponentBlock inspector project={project} node={node} readOnly={readOnly} />
      <ScreenPanel
        key={nodeId}
        project={project}
        boardId={boardId}
        nodeId={nodeId}
        readOnly={readOnly}
      />
      <LayoutPanel project={project} boardId={boardId} nodeId={nodeId} readOnly={readOnly} />
    </Section>
  );
}

/** Line colors offered for connectors; the first is the default (mock: #4B5563). */
const CONNECTOR_STROKES = [
  ["slate", "#4B5563"],
  ["violet", "#5B3DF5"],
  ["blue", "#2470EB"],
  ["green", "#0F9D6E"],
  ["magenta", "#D33A82"],
  ["ink", "#16191E"],
] as const;

const CAP_ICONS = {
  none: "capNone",
  arrow: "capArrow",
  triangle: "capTriangle",
  dot: "capDot",
  bar: "capBar",
} as const;

const sameConnectorView = (a: ConnectorView | null, b: ConnectorView | null) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Connector section (mock: inspector "Connector"): the route style, the caps of both ends, the
 * line color, dashes and the label. Connectors are drawing only: inert in prototypes.
 */
export function ConnectorProperties({ project, boardId, nodeId, readOnly = false }: Props) {
  const t = useT("common");
  const node = nodeOf(project, boardId, nodeId);
  const view =
    useYValue(node, () => (node ? readConnectorView(node) : null), sameConnectorView) ?? null;
  if (!view) return null;
  const set = (patch: Parameters<typeof setWhiteboardFields>[3]) => {
    if (!readOnly) setWhiteboardFields(project, boardId, nodeId, patch);
  };
  const caps = (which: "startCap" | "endCap") => (
    <Prop label={t(`whiteboard.connector.${which}`)}>
      <Segmented<ConnectorCap>
        block
        disabled={readOnly}
        aria-label={t(`whiteboard.connector.${which}`)}
        value={view[which]}
        options={CONNECTOR_CAPS.map((value) => ({
          value,
          icon: CAP_ICONS[value],
          iconOnly: true,
          label: t(`whiteboard.connector.caps.${value}`),
        }))}
        onValueChange={(value) => {
          set({ [which]: value });
        }}
      />
    </Prop>
  );
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="connector" size="sm" />
          {t("whiteboard.connector.title")}
        </span>
      }
      aria-label={t("whiteboard.connector.title")}
    >
      <Segmented<ConnectorStyle>
        block
        disabled={readOnly}
        aria-label={t("whiteboard.connector.style")}
        value={view.style}
        options={CONNECTOR_STYLES.map((value) => ({
          value,
          label: t(`whiteboard.connector.styles.${value}`),
        }))}
        onValueChange={(value) => {
          set({ style: value });
        }}
      />
      {caps("startCap")}
      {caps("endCap")}
      <p className="wb-label">{t("whiteboard.connector.stroke")}</p>
      <SwatchPicker
        aria-label={t("whiteboard.connector.stroke")}
        disabled={readOnly}
        value={
          CONNECTOR_STROKES.find(
            ([, color]) => color.toLowerCase() === view.stroke.toLowerCase(),
          )?.[1] ?? null
        }
        options={CONNECTOR_STROKES.map(([name, color]) => ({
          value: color,
          color,
          label: t(`whiteboard.connector.colors.${name}`),
        }))}
        onValueChange={(value) => {
          set({ stroke: value });
        }}
      />
      <Prop label={t("whiteboard.connector.dashed")}>
        <Toggle
          label={t("whiteboard.connector.dashed")}
          checked={view.dashed}
          disabled={readOnly}
          onChange={(event) => {
            set({ dashed: event.target.checked });
          }}
        />
      </Prop>
      <Prop label={t("whiteboard.connector.label")}>
        <NodeTextField
          project={project}
          boardId={boardId}
          nodeId={nodeId}
          field="label"
          label={t("whiteboard.connector.label")}
          rows={1}
          readOnly={readOnly}
        />
      </Prop>
      <LinkPanel project={project} boardId={boardId} nodeId={nodeId} readOnly={readOnly} />
    </Section>
  );
}

/**
 * Section section (mock: inspector "Section"): the name and the color. The name is committed on
 * Enter or blur, Esc puts the stored one back; each change is one undoable user transaction.
 */
export function SectionProperties({ project, boardId, nodeId, readOnly = false }: Props) {
  const t = useT("common");
  const node = nodeOf(project, boardId, nodeId);
  const name = useYValue(node, () => {
    const value = field(node, "name");
    return typeof value === "string" ? value : "";
  });
  const color = useYValue(node, () => sectionColorOf(field(node, "fill"))) ?? null;
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const next = draft.trim();
    if (!readOnly && next !== "" && next !== name) renameNode(project, boardId, nodeId, next);
  };
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="section" size="sm" />
          {t("whiteboard.section.title")}
        </span>
      }
      aria-label={t("whiteboard.section.title")}
    >
      <Prop label={t("whiteboard.section.name")}>
        <Input
          size="sm"
          aria-label={t("whiteboard.section.name")}
          value={draft ?? name ?? ""}
          disabled={readOnly}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
            if (event.key === "Escape") setDraft(null);
          }}
        />
      </Prop>
      <p className="wb-label">{t("whiteboard.section.color")}</p>
      <SwatchPicker<SectionColor>
        aria-label={t("whiteboard.section.color")}
        value={color}
        disabled={readOnly}
        options={SECTION_COLORS.map((value) => ({
          value,
          color: sectionFill(value),
          label: t(`whiteboard.section.colors.${value}`),
        }))}
        onValueChange={(value) => {
          setWhiteboardFields(project, boardId, nodeId, { fill: value });
        }}
      />
      <WireframePanel
        key={nodeId}
        project={project}
        boardId={boardId}
        nodeId={nodeId}
        readOnly={readOnly}
      />
    </Section>
  );
}

export function FreehandProperties({ project, boardId, nodeId, readOnly = false }: Props) {
  const t = useT("common");
  const node = nodeOf(project, boardId, nodeId);
  const view = useYValue(
    node,
    () => (node ? readPen(node) : null),
    (a, b) => a?.stroke === b?.stroke && a?.width === b?.width,
  );
  if (!view) return null;
  const set = (patch: { stroke?: string; width?: number }) => {
    if (!readOnly) setWhiteboardFields(project, boardId, nodeId, patch);
  };
  return (
    <Section title={t("canvas.tools.pen")} aria-label={t("canvas.tools.pen")}>
      <SwatchPicker
        aria-label={t("whiteboard.shape.stroke")}
        disabled={readOnly}
        value={view.stroke}
        options={SHAPE_STROKES.map(([name, color]) => ({
          value: color,
          color,
          label: t(`whiteboard.shape.colors.${name}`),
        }))}
        onValueChange={(stroke) => {
          set({ stroke });
        }}
      />
      <NumberField
        px
        label={t("whiteboard.shape.strokeWidth")}
        value={view.width}
        disabled={readOnly}
        onCommit={(width) => {
          if (width !== null) set({ width });
        }}
      />
    </Section>
  );
}
