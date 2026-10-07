import { useState, type ReactNode } from "react";
import { Field } from "../../ui";

type Props = {
  /** Accessible name; the prefix is only a visual hint. */
  label: string;
  /** The stored value; null shows the placeholder. */
  value: number | null;
  /** Called with the typed number (null when emptied). The field shows the stored value again. */
  onCommit: (value: number | null) => void;
  /** Short label or icon before the value (W, H, X, Y). */
  pre?: ReactNode;
  /** Shows the px unit after the value. */
  px?: boolean;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
};

const PX = "px";

const text = (value: number | null) => (value === null ? "" : String(value));

/**
 * Numeric property field: the text being typed is kept locally and committed on Enter or blur;
 * Esc, or a value the owner refuses, puts the stored one back. The stored value shows again when it changes
 * elsewhere (a collaborator, undo) while the field is not being edited.
 */
export function NumberField({
  label,
  value,
  onCommit,
  pre,
  px,
  placeholder,
  disabled,
  invalid,
  className,
}: Props) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const trimmed = draft.trim();
    if (trimmed === text(value)) return;
    if (trimmed === "") {
      onCommit(null);
      return;
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) onCommit(parsed);
  };

  return (
    <Field
      pre={pre}
      post={px ? PX : undefined}
      className={className}
      aria-label={label}
      aria-invalid={invalid || undefined}
      inputMode="numeric"
      placeholder={placeholder}
      disabled={disabled}
      value={draft ?? text(value)}
      onChange={(event) => {
        setDraft(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape" && draft !== null) {
          event.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}
