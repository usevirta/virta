import { cx } from "../cx";
import { Icon, type IconName } from "../icons";
import type { ComponentProps } from "react";
import "./List.css";

export function List({ className, ...rest }: ComponentProps<"div">) {
  return <div className={cx("v-list", className)} {...rest} />;
}

type RowCommon = {
  /** Selected row (`is-active`). */
  active?: boolean;
  /** Two-line row that wraps its text. */
  tall?: boolean;
  /** Leading icon. */
  icon?: IconName;
};

export type RowProps =
  | (RowCommon & Omit<ComponentProps<"div">, "ref"> & { as?: "div" })
  | (RowCommon & Omit<ComponentProps<"button">, "ref"> & { as: "button" });

/** 32px row for trees, lists and side panels. Use `as="button"` when the whole row is one action. */
export function Row({ active, tall, icon, as = "div", className, children, ...rest }: RowProps) {
  const classes = cx("v-row", tall && "v-row--tall", active && "is-active", className);
  const content = (
    <>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </>
  );
  if (as === "button") {
    return (
      <button type="button" className={classes} {...(rest as ComponentProps<"button">)}>
        {content}
      </button>
    );
  }
  return (
    <div className={classes} {...(rest as ComponentProps<"div">)}>
      {content}
    </div>
  );
}

export function RowLabel({ className, ...rest }: ComponentProps<"span">) {
  return <span className={cx("v-row__label", className)} {...rest} />;
}

export function RowMeta({ className, ...rest }: ComponentProps<"span">) {
  return <span className={cx("v-row__meta", className)} {...rest} />;
}

export function RowEnd({ className, ...rest }: ComponentProps<"span">) {
  return <span className={cx("v-row__end", className)} {...rest} />;
}

/** Content that only shows while the row is hovered, focused or active. */
export function RowHover({ className, ...rest }: ComponentProps<"span">) {
  return <span className={cx("v-row__hover", className)} {...rest} />;
}

export function RowCaret({
  open,
  className,
  ...rest
}: ComponentProps<"span"> & { open?: boolean }) {
  return (
    <span className={cx("v-row__caret", open && "is-open", className)} aria-hidden="true" {...rest}>
      <Icon name="chevR" size="sm" />
    </span>
  );
}
