import { cx } from "../cx";
import { Icon } from "../icons";
import type { CSSProperties, ComponentProps } from "react";
import "./Avatar.css";

export type AvatarColor = "me" | "c1" | "c2" | "c3";

export type AvatarProps = Omit<ComponentProps<"span">, "children" | "color"> & {
  /** Full name, used as the accessible name. */
  name: string;
  /** One or two letters shown inside people avatars. */
  initials?: string;
  /** Collaborator color token. Ignored for agents, which always use the agent color. */
  color?: AvatarColor;
  size?: "sm" | "md" | "lg";
  /** External agent: hexagonal shape with the agent color. */
  agent?: boolean;
  /** Draws the ring shown while following this person. */
  following?: boolean;
};

export function Avatar({
  name,
  initials,
  color = "c1",
  size = "md",
  agent,
  following,
  className,
  style,
  ...rest
}: AvatarProps) {
  const vars = { "--av": `var(--${color})`, ...style } as CSSProperties;
  return (
    <span
      role="img"
      aria-label={name}
      className={cx(
        "v-avatar",
        size !== "md" && `v-avatar--${size}`,
        agent && "v-avatar--agent",
        following && "is-following",
        className,
      )}
      style={vars}
      {...rest}
    >
      {agent ? <Icon name="spark" /> : initials}
      {agent ? null : <span className="v-avatar__ring" aria-hidden="true" />}
    </span>
  );
}

export type AvatarStackProps = ComponentProps<"div"> & {
  /** Accessible name of the group, for example "People on this board". */
  "aria-label": string;
};

/** Overlapping avatars, as in the presence area of the top bar. */
export function AvatarStack({ className, ...rest }: AvatarStackProps) {
  return <div role="group" className={cx("v-avatars", className)} {...rest} />;
}
