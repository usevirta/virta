import { cx } from "../cx";
import { Icon, type IconName } from "../icons";
import { Tooltip } from "./Tooltip";
import type { ComponentProps } from "react";
import "./ToolButton.css";

export type ToolButtonProps = Omit<ComponentProps<"button">, "children" | "aria-label"> & {
  icon: IconName;
  /** Accessible name, also shown as the tooltip. */
  label: string;
  /** Shortcut shown in the tooltip. */
  kbd?: string;
  /** Selected tool. */
  active?: boolean;
  /** Dock variant: 40px, solid accent when active. */
  dock?: boolean;
  /** Draw the corner caret of a tool group. */
  caret?: boolean;
  /** Active color: accent (default) or the flow blue of prototype links. */
  tone?: "accent" | "flow";
};

/** Icon-only button for toolbars and the dock. */
export function ToolButton({
  icon,
  label,
  kbd,
  active,
  dock,
  caret,
  tone = "accent",
  className,
  type = "button",
  ...rest
}: ToolButtonProps) {
  return (
    <Tooltip content={label} kbd={kbd}>
      <button
        type={type}
        className={cx(
          "v-tool",
          dock && "v-tool--dock",
          tone === "flow" && "v-tool--flow",
          active && "is-active",
          className,
        )}
        aria-label={label}
        aria-pressed={active}
        {...rest}
      >
        <Icon name={icon} />
        {caret ? <span className="v-tool__caret" aria-hidden="true" /> : null}
      </button>
    </Tooltip>
  );
}
