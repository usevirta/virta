import { ToggleGroup } from "radix-ui";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons";
import { Tooltip } from "./Tooltip";
import "./Segmented.css";

export type SegmentedOption<V extends string> = {
  value: V;
  /** Visible text, or the accessible name and tooltip when `iconOnly`. */
  label: string;
  count?: number;
  icon?: IconName;
  iconOnly?: boolean;
  disabled?: boolean;
};

export type SegmentedProps<V extends string> = {
  value: V;
  onValueChange: (value: V) => void;
  options: readonly SegmentedOption<V>[];
  /** Accessible name of the group. */
  "aria-label": string;
  /** Stretch to the container, options share the width. */
  block?: boolean;
  /** Shown but not operable (read-only inspector). */
  disabled?: boolean;
  className?: string;
};

/** Short exclusive choice (viewport, mode, theme, alignment). Arrow keys move between options. */
export function Segmented<V extends string>({
  value,
  onValueChange,
  options,
  block,
  disabled,
  className,
  "aria-label": ariaLabel,
}: SegmentedProps<V>) {
  const iconsOnly = options.every((option) => option.iconOnly);
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(next) => {
        // A single-select group reports "" when the active item is pressed again; keep the value.
        if (next) onValueChange(next as V);
      }}
      aria-label={ariaLabel}
      disabled={disabled}
      className={cx("v-seg", block && "v-seg--block", iconsOnly && "v-seg--icons", className)}
    >
      {options.map((option) => {
        const item = (
          <ToggleGroup.Item
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            aria-label={option.iconOnly ? option.label : undefined}
            className={cx(option.value === value && "is-active")}
          >
            {option.icon ? <Icon name={option.icon} /> : null}
            {option.iconOnly ? null : <span>{option.label}</span>}
            {option.count !== undefined ? (
              <span aria-hidden="true" className="v-micro">
                {option.count}
              </span>
            ) : null}
          </ToggleGroup.Item>
        );
        return option.iconOnly ? (
          <Tooltip key={option.value} content={option.label}>
            {item}
          </Tooltip>
        ) : (
          item
        );
      })}
    </ToggleGroup.Root>
  );
}
