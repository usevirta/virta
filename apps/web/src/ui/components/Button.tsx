import { cx } from "../cx";
import { Tooltip } from "./Tooltip";
import type { ComponentProps } from "react";
import "./Button.css";

export type ButtonVariant = "default" | "primary" | "soft" | "ghost" | "danger" | "flow" | "rec";

type Common = Omit<ComponentProps<"button">, "aria-label"> & {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  block?: boolean;
  /** Pressed or selected state, mapped to `is-active` and `aria-pressed`. */
  active?: boolean;
  /** Tooltip text and shortcut. */
  tip?: string;
  kbd?: string;
};

export type ButtonProps =
  | (Common & { icon?: false; "aria-label"?: string })
  /** An icon-only button has no text, so it must carry an accessible name. */
  | (Common & { icon: true; "aria-label": string });

export function Button({
  variant = "default",
  size = "md",
  block,
  active,
  icon,
  tip,
  kbd,
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  const button = (
    <button
      type={type}
      className={cx(
        "v-btn",
        variant !== "default" && `v-btn--${variant}`,
        size === "sm" && "v-btn--sm",
        icon && "v-btn--icon",
        block && "v-btn--block",
        active && "is-active",
        className,
      )}
      aria-pressed={active}
      {...rest}
    />
  );
  return tip ? (
    <Tooltip content={tip} kbd={kbd}>
      {button}
    </Tooltip>
  ) : (
    button
  );
}
