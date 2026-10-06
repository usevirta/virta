import { cx } from "../cx";
import type { ComponentProps } from "react";
import "./Kbd.css";

export function Kbd({ className, ...rest }: ComponentProps<"kbd">) {
  return <kbd className={cx("v-kbd", className)} {...rest} />;
}
