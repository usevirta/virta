import { cx } from "../cx";
import type { ComponentProps } from "react";

export function Stack({ className, ...rest }: ComponentProps<"div">) {
  return <div className={cx("v-stack", className)} {...rest} />;
}

export function HStack({ className, ...rest }: ComponentProps<"div">) {
  return <div className={cx("v-hstack", className)} {...rest} />;
}

export function Spacer({ className, ...rest }: ComponentProps<"span">) {
  return <span className={cx("v-spacer", className)} aria-hidden="true" {...rest} />;
}

export function Grid({
  columns,
  className,
  ...rest
}: ComponentProps<"div"> & { columns: 2 | 3 | 4 }) {
  return <div className={cx(`v-grid${columns}`, className)} {...rest} />;
}

export function Divider({ className, ...rest }: ComponentProps<"hr">) {
  return <hr className={cx("v-divider", className)} {...rest} />;
}

export function Scroll({ className, ...rest }: ComponentProps<"div">) {
  return <div className={cx("v-scroll", className)} {...rest} />;
}
