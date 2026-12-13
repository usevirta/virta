import { initialsOf } from "../app/layout/initials";
import { useT } from "../i18n/hooks";
import { Avatar, Icon } from "../ui";
import { holderColor, type LockHolderInfo } from "./holder";
import type { CSSProperties, ReactNode } from "react";
import "./locks.css";

type Props = {
  /** Who holds the lock; nothing is shown without one. */
  holder: LockHolderInfo | null;
  /**
   * `badge`: the pill in a frame label. `banner`: the floating bar at the top of the canvas while
   * a locked page is focused (the full banner with "request control" comes with M8).
   */
  variant: "badge" | "banner";
  /** Actions at the end of the banner (exit edit mode, request control). */
  children?: ReactNode;
};

/** Private-use placeholder that marks where the bold name goes in a translated sentence. */
const NAME_SLOT = "";

/** Read-only indicator: someone else holds the page lock (10 · Multiplayer). */
export function LockIndicator({ holder, variant, children }: Props) {
  const t = useT("common");
  if (holder === null) return null;
  const color = holderColor(holder);
  const avatar = (
    <Avatar
      name={holder.name}
      initials={initialsOf(holder.name, "")}
      color={color}
      agent={holder.agent}
      size="sm"
      aria-hidden="true"
      role="presentation"
    />
  );

  if (variant === "badge") {
    return (
      <span
        role="img"
        aria-label={t("locks.badge", { name: holder.name })}
        title={t("locks.badge", { name: holder.name })}
        className={holder.agent ? "lk-badge lk-badge--agent" : "lk-badge"}
        style={{ "--lk": `var(--${color})` } as CSSProperties}
      >
        {holder.agent ? avatar : <Icon name="lock" />}
        <span className="lk-badge__t">{holder.name}</span>
      </span>
    );
  }

  const [before = "", after = ""] = t("locks.banner", { name: NAME_SLOT }).split(NAME_SLOT);
  return (
    <div className="lk-banner-wrap">
      <div className="lk-banner" role="status">
        {avatar}
        <span className="lk-banner__text">
          {before}
          <b>{holder.name}</b>
          {after}
        </span>
        {children}
      </div>
    </div>
  );
}
