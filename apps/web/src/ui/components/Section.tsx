import { cx } from "../cx";
import type { ComponentProps, ReactNode } from "react";
import "./Section.css";

export type SectionProps = Omit<ComponentProps<"section">, "title"> & {
  title: ReactNode;
  /** Buttons at the end of the heading. */
  actions?: ReactNode;
};

/** Inspector section: a heading with optional actions above its content. */
export function Section({ title, actions, className, children, ...rest }: SectionProps) {
  return (
    <section className={cx("v-section", className)} {...rest}>
      <div className="v-section__head">
        <h3>{title}</h3>
        {actions ? <div className="v-section__actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export type PropProps = ComponentProps<"div"> & {
  label: ReactNode;
  /** Id of the control, so the label is associated with it. */
  htmlFor?: string;
};

/** One property row: a 72px label next to its control. */
export function Prop({ label, htmlFor, className, children, ...rest }: PropProps) {
  return (
    <div className={cx("v-prop", className)} {...rest}>
      {htmlFor ? (
        <label htmlFor={htmlFor}>{label}</label>
      ) : (
        <span className="v-prop__label">{label}</span>
      )}
      {children}
    </div>
  );
}
