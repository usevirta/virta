import { Icon, cx, type IconName } from "../../ui";
import type { ReactNode } from "react";

type Props = {
  icon: IconName;
  page: string;
  snapshot: string;
  viewport: string;
  /** The frame is selected: the label takes the accent color. */
  selected?: boolean;
  /** Badges at the end of the label (lock, errors). */
  children?: ReactNode;
};

/**
 * Label above a frame (03 · Frame): `page name · snapshot name · breakpoint`, then the badges. It
 * keeps a constant screen size through the inverse zoom of the viewport layer.
 */
export function FrameLabel({ icon, page, snapshot, viewport, selected = false, children }: Props) {
  return (
    <div className={cx("nd-flabel", selected && "is-selected")}>
      <span className="nd-flabel__main">
        <Icon name={icon} size="sm" />
        <b>{page}</b>
        <span className="nd-flabel__meta">
          <i>·</i>
          <span>{snapshot}</span>
          <i>·</i>
          <span>{viewport}</span>
        </span>
      </span>
      {children ? <span className="nd-flabel__badges">{children}</span> : null}
    </div>
  );
}
