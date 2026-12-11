import { Field, Tooltip } from "../../../ui";
import { useDraft } from "./use-draft";
import type { ReactNode } from "react";

export type ValueFieldProps = {
  /** Short label or icon before the value (W, T, a gap icon). */
  pre: ReactNode;
  /** Accessible name and tooltip. */
  label: string;
  /** What the field shows while it is not being edited. */
  value: string;
  disabled: boolean;
  /** Called once with what the user typed (see `useDraft`). */
  onCommit: (next: string) => void;
  /** Placeholder when there is no value. */
  placeholder?: string;
  /** Buttons after the value (the variable picker). */
  after?: ReactNode;
  /** The value is a variable reference: shown with the bound look. */
  bound?: boolean;
  className?: string;
};

/**
 * A value of a Design tab panel (size, gap, spacing, radius, ...): a design-system `Field` with
 * a short prefix, showing the page's value and writing what the user types on commit.
 */
export function ValueField({
  pre,
  label,
  value,
  disabled,
  onCommit,
  placeholder,
  after,
  bound,
  className,
}: ValueFieldProps) {
  const draft = useDraft(value, onCommit, disabled);
  return (
    <Tooltip content={label}>
      <Field
        className={className}
        pre={pre}
        post={after}
        bound={bound}
        aria-label={label}
        placeholder={placeholder}
        {...draft}
      />
    </Tooltip>
  );
}
