import { useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";

type DraftElement = HTMLInputElement | HTMLTextAreaElement;

/**
 * Props for a text control of a Design tab panel that edits a value of the page. It shows the
 * live `value` (a peer's edit included) until the user types; from then on it shows the draft,
 * and calls `onCommit` once, on blur or Enter (Mod+Enter in a textarea), when the draft differs
 * from `value`. Focusing and leaving without typing writes nothing. Escape drops the draft, and
 * so does the control becoming `disabled` (lock lost, element gone). Spread the result on an
 * `Input`, `Textarea` or `Field`.
 */
export function useDraft(value: string, onCommit: (next: string) => void, disabled = false) {
  // null: nothing typed since focus, the control shows `value`.
  const [draft, setDraft] = useState<string | null>(null);
  const [wasDisabled, setWasDisabled] = useState(disabled);
  if (wasDisabled !== disabled) {
    setWasDisabled(disabled);
    if (disabled) setDraft(null);
  }
  const cancelled = useRef(false);
  return {
    value: draft ?? value,
    disabled,
    onFocus: () => {
      cancelled.current = false;
    },
    onChange: (event: ChangeEvent<DraftElement>) => {
      setDraft(event.currentTarget.value);
    },
    onBlur: () => {
      if (!cancelled.current && !disabled && draft !== null && draft !== value) onCommit(draft);
      setDraft(null);
    },
    onKeyDown: (event: KeyboardEvent<DraftElement>) => {
      // Enter that confirms an input method composition is not a commit.
      if (event.nativeEvent.isComposing) return;
      const multiline = event.currentTarget instanceof HTMLTextAreaElement;
      if (event.key === "Escape") {
        cancelled.current = true;
        setDraft(null);
        event.currentTarget.blur();
      } else if (event.key === "Enter" && (!multiline || event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        event.currentTarget.blur();
      }
    },
  };
}
