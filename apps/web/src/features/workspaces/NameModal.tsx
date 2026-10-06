import { useId, useRef, useState, type FormEvent } from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Input, Modal } from "../../ui";

export type NameModalProps = {
  title: string;
  description?: string;
  label: string;
  placeholder?: string;
  submitLabel: string;
  initialValue?: string;
  maxLength: number;
  /** Saves the trimmed name; a rejection keeps the dialog open and shows the translated error. */
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
};

/**
 * Dialog with one required name field, used to create and rename workspaces and projects.
 * Mount it when needed so every opening starts from a fresh state.
 */
export function NameModal({
  title,
  description,
  label,
  placeholder,
  submitLabel,
  initialValue = "",
  maxLength,
  onSubmit,
  onClose,
}: NameModalProps) {
  const t = useT("common");
  const errorMessage = useErrorMessage();
  const formId = useId();
  const inputId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const value = name.trim();
    if (!value) {
      setError(t("names.required"));
      inputRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit(value);
    } catch (failure) {
      setError(errorMessage(failure));
      setSaving(false);
      inputRef.current?.focus();
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      initialFocus={inputRef}
      title={title}
      {...(description ? { description } : {})}
      footer={
        <>
          <Button onClick={onClose}>{t("actions.cancel")}</Button>
          <Button type="submit" form={formId} variant="primary" aria-disabled={saving || undefined}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void submit(event)} noValidate>
        <label className="v-label" htmlFor={inputId}>
          {label}
        </label>
        <Input
          ref={inputRef}
          id={inputId}
          value={name}
          maxLength={maxLength}
          autoComplete="off"
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <div id={errorId} role="alert">
          {error ? (
            <p className="ws-form-error">
              <Icon name="warning" />
              <span>{error}</span>
            </p>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
