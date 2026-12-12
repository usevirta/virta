import { FrameNode, type BoardId, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import {
  readBreakpointSettings,
  sameBreakpointSettings,
  type BreakpointSettings,
} from "@virta/schema/ops";
import {
  moveNode,
  setFrameBreakpoint,
  setFrameClip,
  setFrameHeight,
  setFramePage,
  setFrameWidth,
} from "@virta/schema/ops";
import { useMemo } from "react";
import { MAX_SIZE } from "../../canvas/nodes/node-box";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { PROJECT_SETTINGS_PANEL } from "../../settings/settings-panel";
import { openPanel } from "../../shell/panels/registry";
import { Button, Icon, Prop, Section, Segmented, Select, Toggle, type IconName } from "../../ui";
import { readPages, samePages } from "../left/pages-model";
import { FrameGridProp } from "./FrameGrid";
import { FrameSnapshotProp } from "./FrameSnapshot";
import { NumberField } from "./NumberField";
import type * as Y from "yjs";
import "./right.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  /** Viewers read the properties but cannot change them. */
  readOnly?: boolean;
};

/** Above this many breakpoints the viewport choice is a select: segments would not fit the inspector. */
const MAX_SEGMENTS = 2;
const CUSTOM = "custom";
/** Below this width the breakpoint shows the phone icon, as the frame label does. */
const MOBILE_WIDTH = 768;

const iconFor = (width: number): IconName => (width < MOBILE_WIDTH ? "mobile" : "desktop");

const sameFrame = (a: FrameNode | null, b: FrameNode | null) =>
  a === b || (a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));

function readFrame(node: Y.Map<unknown>): FrameNode | null {
  const parsed = FrameNode.safeParse(node.toJSON());
  return parsed.success ? parsed.data : null;
}

/**
 * Design section of a selected frame (03 · Frame): the page it shows, its viewport (a project
 * breakpoint or a custom width), height (fixed or auto), position and clipping. Every change is one
 * undoable user transaction; the frame follows live edits of its breakpoint (see breakpoint-ops).
 */
export function FrameProperties({ project, boardId, frameId, readOnly = false }: Props) {
  const t = useT("common");
  const source = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  const frame = useYValue(source, () => (source ? readFrame(source) : null), sameFrame) ?? null;
  const pages = useYValue(project.pages.y, () => readPages(project), samePages) ?? [];
  const settings: BreakpointSettings = useYValue(
    project.meta.y,
    () => readBreakpointSettings(project),
    sameBreakpointSettings,
  ) ?? { breakpoints: [], defaultBreakpointId: "" };

  const options = useMemo(
    () =>
      settings.breakpoints.map((entry) => ({
        value: entry.id,
        label: entry.name,
        icon: iconFor(entry.width),
      })),
    [settings.breakpoints],
  );
  if (!frame) return null;

  const locked = readOnly || frame.locked;
  const viewport = frame.viewport;
  const bound = settings.breakpoints.find((entry) => entry.id === viewport.breakpointId);
  const choice = bound ? bound.id : CUSTOM;
  const auto = viewport.height === "auto";
  const pick = (id: string) => {
    if (id !== CUSTOM) setFrameBreakpoint(project, boardId, frameId, id);
  };

  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="frame" size="sm" />
          {t("frameProps.title")}
        </span>
      }
      aria-label={t("frameProps.title")}
    >
      <Prop label={t("frameProps.page")} htmlFor="frame-page">
        <Select
          id="frame-page"
          size="sm"
          value={frame.pageId}
          disabled={readOnly}
          onChange={(event) => {
            const page = pages.find((entry) => entry.id === event.target.value);
            if (page) setFramePage(project, boardId, frameId, page.id);
          }}
        >
          {pages.some((page) => page.id === frame.pageId) ? null : (
            <option value={frame.pageId}>{t("frameProps.missingPage")}</option>
          )}
          {pages.map((page) => (
            <option key={page.id} value={page.id}>
              {page.name}
            </option>
          ))}
        </Select>
      </Prop>
      <FrameSnapshotProp
        project={project}
        boardId={boardId}
        frameId={frameId}
        readOnly={readOnly}
      />
      <Prop label={t("frameProps.viewport")} htmlFor="frame-viewport">
        {options.length <= MAX_SEGMENTS ? (
          <Segmented
            block
            aria-label={t("frameProps.viewport")}
            value={choice}
            options={options}
            onValueChange={locked ? () => undefined : pick}
          />
        ) : (
          <Select
            id="frame-viewport"
            size="sm"
            value={choice}
            disabled={locked}
            onChange={(event) => {
              pick(event.target.value);
            }}
          >
            {bound ? null : <option value={CUSTOM}>{t("frameProps.custom")}</option>}
            {settings.breakpoints.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {t("canvas.frame.breakpoint", { name: entry.name, width: entry.width })}
              </option>
            ))}
          </Select>
        )}
      </Prop>
      <div className="fp-grid">
        <NumberField
          pre="W"
          px
          label={t("frameProps.width")}
          value={Math.round(viewport.width)}
          disabled={locked}
          onCommit={(value) => {
            if (value !== null) setFrameWidth(project, boardId, frameId, value);
          }}
        />
        <NumberField
          pre="H"
          px
          label={t("frameProps.height")}
          value={auto ? null : Math.round(viewport.height as number)}
          placeholder={t("frameProps.heightAuto")}
          disabled={locked || auto}
          onCommit={(value) => {
            if (value !== null) setFrameHeight(project, boardId, frameId, value);
          }}
        />
      </div>
      <Prop label={t("frameProps.heightMode")}>
        <Segmented
          block
          aria-label={t("frameProps.heightMode")}
          value={auto ? "auto" : "fixed"}
          options={[
            { value: "fixed", label: t("frameProps.heightFixed") },
            { value: "auto", label: t("frameProps.heightAuto") },
          ]}
          onValueChange={(mode) => {
            if (locked) return;
            setFrameHeight(
              project,
              boardId,
              frameId,
              mode === "auto" ? "auto" : Math.min(MAX_SIZE, Math.max(1, Math.round(frame.h))),
            );
          }}
        />
      </Prop>
      <div className="fp-grid">
        <NumberField
          pre="X"
          label={t("frameProps.x")}
          value={Math.round(frame.x)}
          disabled={locked}
          onCommit={(value) => {
            if (value !== null) moveNode(project, boardId, frameId, { x: value, y: frame.y });
          }}
        />
        <NumberField
          pre="Y"
          label={t("frameProps.y")}
          value={Math.round(frame.y)}
          disabled={locked}
          onCommit={(value) => {
            if (value !== null) moveNode(project, boardId, frameId, { x: frame.x, y: value });
          }}
        />
      </div>
      <Prop label={t("frameProps.clip")}>
        <Toggle
          label={t("frameProps.clip")}
          checked={frame.clip}
          disabled={readOnly}
          onChange={(event) => {
            setFrameClip(project, boardId, frameId, event.target.checked);
          }}
        />
      </Prop>
      <FrameGridProp project={project} boardId={boardId} frameId={frameId} readOnly={readOnly} />
      <Button
        variant="ghost"
        size="sm"
        className="fp-link"
        onClick={() => {
          openPanel(PROJECT_SETTINGS_PANEL);
        }}
      >
        <Icon name="breakpoint" size="sm" />
        {t("frameProps.manageBreakpoints")}
      </Button>
    </Section>
  );
}
