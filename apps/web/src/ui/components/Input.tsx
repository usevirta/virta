import { cx } from "../cx";
import type { ComponentProps } from "react";
import "./Input.css";

type Size = "md" | "sm";

export type InputProps = Omit<ComponentProps<"input">, "size"> & { size?: Size };

export function Input({ size = "md", className, ...rest }: InputProps) {
  return <input className={cx("v-input", size === "sm" && "v-input--sm", className)} {...rest} />;
}

export type SelectProps = Omit<ComponentProps<"select">, "size"> & { size?: Size };

/** Native select with the design system look; options are plain `<option>` children. */
export function Select({ size = "md", className, ...rest }: SelectProps) {
  return (
    <select className={cx("v-select", size === "sm" && "v-select--sm", className)} {...rest} />
  );
}

export function Textarea({ className, ...rest }: ComponentProps<"textarea">) {
  return <textarea className={cx("v-textarea", className)} {...rest} />;
}
