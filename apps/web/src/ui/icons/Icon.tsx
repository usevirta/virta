import { cx } from "../cx";
import { ICON_PATHS, type IconName } from "./icon-set";
import type { SVGProps } from "react";

export type IconSize = "sm" | "md" | "lg";

export type IconProps = Omit<SVGProps<SVGSVGElement>, "name" | "children"> & {
  name: IconName;
  /** 13px, 16px (default) or 20px. Components with their own icon size override it in CSS. */
  size?: IconSize;
  /** Accessible name. Without it the icon is decorative and hidden from assistive technology. */
  label?: string;
};

/** Tonal 24x24 stroke icon. Uses currentColor only; the `f` paths carry the tonal fill. */
export function Icon({ name, size = "md", label, className, ...rest }: IconProps) {
  const labelled = label
    ? ({ role: "img", "aria-label": label } as const)
    : ({ "aria-hidden": true } as const);
  return (
    <svg
      className={cx("ic", size !== "md" && `ic--${size}`, className)}
      viewBox="0 0 24 24"
      focusable="false"
      {...labelled}
      {...rest}
      dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] }}
    />
  );
}
