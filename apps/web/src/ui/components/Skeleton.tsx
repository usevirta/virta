import { cx } from "../cx";
import type { ComponentProps } from "react";
import "./Skeleton.css";

export type SkeletonProps = Omit<ComponentProps<"div">, "children"> & {
  /** What is loading, for assistive technology. */
  label: string;
};

/** A shimmering block standing in for content that is loading; it fills its box. */
export function Skeleton({ label, className, ...rest }: SkeletonProps) {
  return <div role="status" aria-label={label} className={cx("v-skeleton", className)} {...rest} />;
}
