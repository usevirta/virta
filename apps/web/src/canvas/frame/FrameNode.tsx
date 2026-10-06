import { useEffect, useState } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useHoldsPageLock, usePageLockHolder } from "../../locks/usePageLock";
import { cx } from "../../ui";
import { AUTO_HEIGHT_WRITE_DELAY_MS, autoHeightToWrite, writeAutoHeight } from "./auto-height";
import { useFrameEnv } from "./frame-env";
import {
  readBreakpointName,
  readFramePage,
  readFrameProps,
  readPageLabel,
  readSnapshotName,
  sameFramePage,
  sameFrameProps,
  samePageLabel,
} from "./frame-props";
import { FrameBadges } from "./FrameBadges";
import { FrameLabel } from "./FrameLabel";
import { FrameView } from "./FrameView";
import { useNearViewport } from "./use-near-viewport";
import type { FrameHostState } from "./FrameHost";
import type { NodeRendererProps } from "../nodes/registry";
import "./frame.css";

const INITIAL_STATE: FrameHostState = { height: null, capped: false, errors: [], suppressed: 0 };

/** Below this width the label shows a phone icon, otherwise a desktop one. */
const MOBILE_WIDTH = 768;

/**
 * A frame (03 · Frame): the page rendered live in a sandboxed iframe at the frame viewport, with
 * the label `page · snapshot · breakpoint` and its badges above it. Auto height follows the
 * measured document (see `auto-height.ts` for who writes it); `clip` cuts content outside the
 * frame, otherwise a fixed-height frame lets it show below.
 */
export function FrameNode({ box, node, project }: NodeRendererProps) {
  const t = useT("common");
  const props = useYValue(node, () => readFrameProps(node), sameFrameProps) ?? null;
  const pageLabel =
    useYValue(project.pages.y, () => readPageLabel(project, box.pageId), samePageLabel) ?? null;
  const page =
    useYValue(project.pages.y, () => readFramePage(project, box.pageId), sameFramePage) ?? null;
  const snapshotName =
    useYValue(project.snapshots.y, () => readSnapshotName(project, props?.snapshotId ?? null)) ??
    null;
  const breakpointName =
    useYValue(project.meta.y, () => readBreakpointName(project, props?.viewport.breakpointId)) ??
    null;
  const sourceDocId = page?.sourceDocId ?? null;
  const lockedBy = usePageLockHolder(sourceDocId);
  const holdsLock = useHoldsPageLock(sourceDocId);
  const [state, setState] = useState<FrameHostState>(INITIAL_STATE);

  const viewport = props?.viewport ?? null;
  const auto = viewport?.height === "auto";
  const cardHeight = auto ? (state.height ?? box.h) : box.h;
  const fixedHeight = viewport && viewport.height !== "auto" ? viewport.height : cardHeight;
  const clip = props?.clip ?? true;
  const iframeHeight = auto || clip ? fixedHeight : Math.max(fixedHeight, state.height ?? 0);
  const near = useNearViewport({ x: box.x, y: box.y, w: box.w, h: cardHeight });
  const env = useFrameEnv(near && page !== null && viewport !== null);

  // Only the lock holder stores the measured height (auto-height.ts).
  const heightToWrite = auto && holdsLock ? autoHeightToWrite(state.height, box.h) : null;
  useEffect(() => {
    if (heightToWrite === null) return;
    const timer = setTimeout(() => {
      writeAutoHeight(node, heightToWrite);
    }, AUTO_HEIGHT_WRITE_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [node, heightToWrite]);

  const pageName = pageLabel?.name ?? box.name ?? t("canvas.frame.untitled");
  const width = viewport ? Math.round(viewport.width) : Math.round(box.w);
  const viewportLabel = breakpointName
    ? t("canvas.frame.breakpoint", { name: breakpointName, width })
    : t("canvas.frame.customViewport", { width });
  const icon = pageLabel?.kind === "email" ? "mail" : width < MOBILE_WIDTH ? "mobile" : "desktop";

  return (
    <div className="nd-frame" style={auto ? { height: cardHeight } : undefined}>
      <FrameLabel
        icon={icon}
        page={pageName}
        snapshot={snapshotName ?? t("canvas.frame.defaultState")}
        viewport={viewportLabel}
      >
        <FrameBadges
          lockedBy={lockedBy}
          errors={state.errors}
          suppressed={state.suppressed}
          capped={auto && state.capped}
          unavailable={env === "failed"}
        />
      </FrameLabel>
      <div className={cx("nd-frame__body", !clip && "nd-frame__body--overflow")}>
        {near && page && viewport && env !== null && env !== "failed" ? (
          <FrameView
            env={env}
            sourceDocId={page.sourceDocId}
            meta={page.meta}
            width={viewport.width}
            height={iframeHeight}
            title={t("canvas.frame.title", { name: pageName })}
            onState={setState}
          />
        ) : null}
      </div>
    </div>
  );
}
