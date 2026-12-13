import { readStartingPoints } from "@virta/schema/ops";
import { resolveValue, indexVariables } from "@virta/tokens";
import { useContext, useMemo, type ReactNode } from "react";
import { useFrameActions } from "../../canvas/frame/use-frame-menu";
import { useTokenPreview, useTokenSheet } from "../../canvas/frame/useTokenSheet";
import { useYValue } from "../../collab/useYValue";
import { CommentsContext } from "../../features/comments/CommentsPanel";
import { sortedStyles } from "../../features/tokens/styles/style-model";
import { useT } from "../../i18n/hooks";
import { openPanel } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  Icon,
  List,
  Row,
  RowLabel,
  RowMeta,
  Section,
  Toggle,
  type IconName,
} from "../../ui";
import type { LeftPanelValue } from "../left/left-context";
import type { BoardId, NodeId, VarId } from "@virta/schema";

const SAMPLE = "Ag";
const COMMENTS_PANEL = "comments.panel";

type Props = { panel: LeftPanelValue; boardId: BoardId };

export function InspectorSection({
  icon,
  title,
  children,
  count,
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
  count?: number;
}) {
  return (
    <Section
      aria-label={title}
      title={
        <span className="fp-title">
          <Icon name={icon} size="sm" />
          {title}
        </span>
      }
      actions={count !== undefined ? <Badge count>{count}</Badge> : undefined}
    >
      {children}
    </Section>
  );
}

export function FrameActions({ panel, boardId, frameId }: Props & { frameId: NodeId }) {
  const t = useT();
  const present = panel.prototype?.present;
  const actions = useFrameActions({
    ...panel,
    boardId,
    present: present ? (id) => present({ frameId: id }) : null,
  })(frameId);
  if (!actions) return null;
  const buttons = [
    ...(actions.present ? [{ ...actions.present, label: t("canvas.frameMenu.presentShort") }] : []),
    actions.record,
    { ...actions.breakpoints, label: t("inspector.breakpoints") },
    actions.duplicate,
    { ...actions.exportFrame, label: t("exports.title") },
    actions.inspect,
  ];
  return (
    <InspectorSection title={t("inspector.actions")} icon="spark">
      <div className="fp-grid fp-actions">
        {buttons.map((action) => (
          <Button
            key={action.icon}
            size="sm"
            disabled={"disabled" in action && action.disabled}
            onClick={action.onSelect}
          >
            <Icon name={action.icon} />
            {action.label}
          </Button>
        ))}
      </div>
    </InspectorSection>
  );
}

export function BoardDetails({ panel, boardId }: Props) {
  const t = useT();
  const { project } = panel;
  const { tokens } = useTokenSheet(project);
  const [modes] = useTokenPreview(project);
  const index = useMemo(() => indexVariables(tokens), [tokens]);
  function value(input: string | number | { var: VarId }) {
    if (typeof input !== "object") return input;
    const result = resolveValue(index, input.var, modes);
    return typeof result === "string" || typeof result === "number" ? result : undefined;
  }
  const starts = useYValue(
    project.boards.at(boardId)?.y ?? null,
    () =>
      readStartingPoints(project, boardId).filter(
        (point) =>
          project.boards.at(boardId)?.record("nodes")?.at(point.frameId)?.get("type") === "frame",
      ),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const comments = useContext(CommentsContext)?.mode;
  const count = comments?.threads.filter(
    (thread) =>
      thread.anchor.boardId === boardId && (comments.showResolved || thread.status === "open"),
  ).length;
  return (
    <>
      <InspectorSection title={t("inspector.styles")} icon="type">
        {sortedStyles(tokens.textStyles).map((style) => (
          <div className="fp-style" key={style.id}>
            <span
              aria-hidden="true"
              style={{
                fontWeight: value(style.fontWeight),
                fontFamily: String(value(style.fontFamily) ?? "sans-serif"),
              }}
            >
              {SAMPLE}
            </span>
            <RowLabel>{style.name}</RowLabel>
            <RowMeta>
              {value(style.fontSize) ?? "—"}/{value(style.lineHeight) ?? "—"}
            </RowMeta>
          </div>
        ))}
      </InspectorSection>
      <InspectorSection title={t("prototype.starts.title")} icon="flow">
        <List>
          {starts?.map((point) => (
            <Row key={point.id} icon="play">
              <RowLabel>{point.name}</RowLabel>
              <Button
                size="sm"
                variant="ghost"
                disabled={!panel.prototype?.present}
                onClick={() =>
                  panel.prototype?.present?.({ frameId: point.frameId, startId: point.id })
                }
              >
                {t("prototype.present")}
              </Button>
            </Row>
          ))}
        </List>
      </InspectorSection>
      {comments && (
        <InspectorSection title={t("inspector.comments")} icon="comment" count={count}>
          <div className="fp-resolved">
            {t("pins.show")}
            <Toggle
              label={t("pins.show")}
              checked={comments.showResolved}
              onChange={(event) => comments.setShowResolved(event.currentTarget.checked)}
            />
          </div>
          <Button block size="sm" variant="ghost" onClick={() => openPanel(COMMENTS_PANEL)}>
            <Icon name="comment" />
            {t("canvas.boardMenu.allComments")}
          </Button>
        </InspectorSection>
      )}
      <InspectorSection title={t("inspector.people")} icon="users" count={panel.peerCount ?? 0} />
    </>
  );
}
