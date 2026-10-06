import { cx } from "../cx";
import type { ComponentProps } from "react";
import "./Toggle.css";

export type ToggleProps = Omit<ComponentProps<"input">, "type" | "size" | "aria-label"> & {
  /** Accessible name of the switch. */
  label: string;
};

/** Switch (32x18). Native checkbox with the switch role, so it works with forms and the keyboard. */
export function Toggle({ label, className, ...rest }: ToggleProps) {
  return (
    <label className={cx("v-toggle", className)}>
      <input type="checkbox" role="switch" aria-label={label} {...rest} />
      <span aria-hidden="true" />
    </label>
  );
}

export type CheckboxProps = Omit<ComponentProps<"input">, "type" | "size">;

export function Checkbox({ children, className, ...rest }: CheckboxProps) {
  return (
    <label className={cx("v-check", className)}>
      <input type="checkbox" {...rest} />
      {children}
    </label>
  );
}
