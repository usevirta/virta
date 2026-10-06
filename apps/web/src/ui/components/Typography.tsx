import { cx } from "../cx";
import type { ComponentProps, ElementType } from "react";

export type TextVariant = "display" | "h1" | "h2" | "title" | "label" | "micro" | "num" | "mono";

export type TextProps = ComponentProps<"span"> & {
  /** Type role of the design system. Display, h1 and h2 are the serif headings. */
  variant?: TextVariant;
  tone?: "muted" | "faint";
  /** Single line with an ellipsis. Add a tooltip where the full text matters. */
  ellipsis?: boolean;
  /** Rendered element; headings are not chosen by the visual role. */
  as?: ElementType;
};

export function Text({ variant, tone, ellipsis, as: Tag = "span", className, ...rest }: TextProps) {
  return (
    <Tag
      className={cx(
        variant && `v-${variant}`,
        tone && `v-${tone}`,
        ellipsis && "v-ellipsis",
        className,
      )}
      {...rest}
    />
  );
}
