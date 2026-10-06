import { useEffect, useRef, useState } from "react";
import { MAX_NAME_LENGTH } from "../../doc/board-ops";
import { Input } from "../../ui";

type Props = {
  value: string;
  label: string;
  /** Called with the trimmed text when it changed; blank or unchanged text is a cancel. */
  onCommit: (name: string) => void;
  onCancel: () => void;
};

/** Text field that replaces a row label while it is renamed: Enter or blur saves, Esc cancels. */
export function InlineName({ value, label, onCommit, onCancel }: Props) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = draft.trim();
    if (save && next !== "" && next !== value) onCommit(next);
    else onCancel();
  };

  return (
    <Input
      ref={ref}
      size="sm"
      className="lt-inline"
      aria-label={label}
      value={draft}
      maxLength={MAX_NAME_LENGTH}
      onChange={(event) => {
        setDraft(event.target.value);
      }}
      onClick={(event) => {
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        // Only the keys this field handles stop here; shortcuts such as the mode switch still work.
        if (event.key === "Enter" || event.key === "Escape") {
          event.stopPropagation();
          finish(event.key === "Enter");
        }
      }}
      onBlur={() => {
        finish(true);
      }}
    />
  );
}
