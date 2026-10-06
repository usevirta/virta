import { cx } from "../cx";
import type { ComponentProps } from "react";
import "./Badge.css";

export type BadgeTone = "accent" | "flow" | "danger" | "warning" | "success" | "agent" | "solid";

export type BadgeProps = ComponentProps<"span"> & {
  tone?: BadgeTone;
  /** Small round counter (tab and list counts). */
  count?: boolean;
};

/** Status or count. Never rely on the tone alone: add an icon or text that carries the meaning. */
export function Badge({ tone, count, className, ...rest }: BadgeProps) {
  return (
    <span
      className={cx("v-badge", tone && `v-badge--${tone}`, count && "v-badge--count", className)}
      {...rest}
    />
  );
}

export function Chip({ className, ...rest }: ComponentProps<"span">) {
  return <span className={cx("v-chip", className)} {...rest} />;
}

/** Colored dot. The color is the current text color; set it with a token class or style. */
export function Dot({ className, ...rest }: ComponentProps<"span">) {
  return <span className={cx("v-dot", className)} aria-hidden="true" {...rest} />;
}

export type SwatchProps = Omit<ComponentProps<"span">, "color"> & {
  /** Any CSS color of the user's content, for example a token value or a hex string. */
  color: string;
};

export function Swatch({ color, className, style, ...rest }: SwatchProps) {
  return (
    <span className={cx("v-swatch", className)} style={{ background: color, ...style }} {...rest} />
  );
}
