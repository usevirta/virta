import { cx } from "../cx";
import { Icon } from "../icons";
import { Input } from "./Input";
import type { ComponentProps, ReactNode } from "react";
import "./Field.css";

export type FieldProps = Omit<ComponentProps<"input">, "size" | "children" | "prefix"> & {
  /** Short label or icon before the value (W, H, X, Y). */
  pre?: ReactNode;
  /** Unit after the value. */
  post?: ReactNode;
  /** The value is tied to a token. */
  bound?: boolean;
  /** Replaces the input, for example with a `<select>`. */
  children?: ReactNode;
};

/** Property field with a prefix and a unit, used for the numeric properties of the inspector. */
export function Field({ pre, post, bound, children, className, ...input }: FieldProps) {
  return (
    <label className={cx("v-field", bound && "is-bound", className)}>
      {pre ? <span className="v-field__pre">{pre}</span> : null}
      {children ?? <input {...input} />}
      {post ? <span className="v-field__post">{post}</span> : null}
    </label>
  );
}

export type SearchProps = Omit<ComponentProps<"input">, "size" | "type" | "aria-label"> & {
  /** Accessible name; the placeholder is not a label. */
  label: string;
};

export function Search({ label, className, ...rest }: SearchProps) {
  return (
    <label className={cx("v-search", className)}>
      <Icon name="search" />
      <Input type="search" aria-label={label} {...rest} />
    </label>
  );
}
