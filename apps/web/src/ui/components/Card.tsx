import { cx } from "../cx";
import type { ComponentProps } from "react";
import "./Card.css";

export type CardProps = ComponentProps<"div"> & {
  /** Floating card (shadow instead of a border), the base of Focus pills and cards. */
  float?: boolean;
};

export function Card({ float, className, ...rest }: CardProps) {
  return <div className={cx("v-card", float && "v-card--float", className)} {...rest} />;
}

export function CardHead({ className, ...rest }: ComponentProps<"div">) {
  return <div className={cx("v-card__head", className)} {...rest} />;
}

export function CardTitle({ className, ...rest }: ComponentProps<"h3">) {
  return <h3 className={cx("v-card__title", className)} {...rest} />;
}

export function CardBody({ className, ...rest }: ComponentProps<"div">) {
  return <div className={cx("v-card__body", className)} {...rest} />;
}

export function CardFoot({ className, ...rest }: ComponentProps<"div">) {
  return <div className={cx("v-card__foot", className)} {...rest} />;
}
