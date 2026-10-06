import { cx } from "../cx";
import { Icon, type IconName } from "../icons";
import type { ComponentProps, ReactNode } from "react";
import "./EmptyState.css";

export type EmptyStateProps = Omit<ComponentProps<"div">, "title"> & {
  icon: IconName;
  title: string;
  /** Call to action under the explanation. */
  action?: ReactNode;
};

/** Empty or placeholder state: icon tile, serif title and one line of explanation. */
export function EmptyState({ icon, title, action, className, children, ...rest }: EmptyStateProps) {
  return (
    <div className={cx("v-empty", className)} {...rest}>
      <div className="v-empty__art">
        <Icon name={icon} />
      </div>
      <h2 className="v-empty__title">{title}</h2>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}
