import { useT } from "../../i18n/hooks";
import { LockIndicator } from "../../locks/LockIndicator";
import { usePageLockHolder, usePageSourceDocId } from "../../locks/usePageLock";
import { Icon } from "../../ui";
import type { NodeRendererProps } from "./registry";

/**
 * Frame placeholder: the white card with its shadow and the label above it. The page content
 * (iframe, snapshot, badges) replaces the card body with the frame renderer.
 */
export function FrameNode({ box }: NodeRendererProps) {
  const t = useT("common");
  const label = box.name ?? t("canvas.frame.untitled");
  const lockedBy = usePageLockHolder(usePageSourceDocId(box.pageId));
  return (
    <div className="nd-frame">
      <div className="nd-flabel">
        <span className="nd-flabel__main">
          <Icon name="frame" size="sm" />
          <b>{label}</b>
          <span className="nd-flabel__meta">
            <i>·</i>
            <span>{`${Math.round(box.w)} × ${Math.round(box.h)}`}</span>
          </span>
        </span>
        {lockedBy ? (
          <span className="nd-flabel__badges">
            <LockIndicator holder={lockedBy} variant="badge" />
          </span>
        ) : null}
      </div>
      <div className="nd-frame__body" />
    </div>
  );
}
