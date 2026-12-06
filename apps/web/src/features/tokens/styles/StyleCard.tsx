import { useT } from "../../../i18n/hooks";
import { Button, Icon } from "../../../ui";
import { useEditor } from "../editor-context";
import type { ReactNode } from "react";

type Props = {
  name: string;
  /** The CSS the style generates (`.ts-name`, `--fx-name`, `.grid-name`). */
  cssName: string;
  preview: ReactNode;
  onRename: (next: string) => void;
  onDelete: () => void;
  children: ReactNode;
};

/** One style: preview, name with its generated CSS name, and the editable properties. */
export function StyleCard({ name, cssName, preview, onRename, onDelete, children }: Props) {
  const t = useT("tokens");
  const { readOnly } = useEditor();
  return (
    <li className="tk-style">
      <div className="tk-style__prev">{preview}</div>
      <div className="tk-style__meta">
        <div className="tk-style__name">
          {readOnly ? (
            <b>{name}</b>
          ) : (
            <input
              key={name}
              className="tk-input tk-vname"
              aria-label={t("styles.name", { style: name })}
              defaultValue={name}
              spellCheck={false}
              onBlur={(event) => {
                const next = event.target.value.trim();
                if (next === "" || next === name) {
                  event.target.value = name;
                  return;
                }
                onRename(next);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  event.currentTarget.value = name;
                  event.currentTarget.blur();
                }
              }}
            />
          )}
          {readOnly ? null : (
            <Button
              icon
              variant="ghost"
              size="sm"
              aria-label={t("styles.delete", { style: name })}
              tip={t("styles.delete", { style: name })}
              onClick={onDelete}
            >
              <Icon name="trash" />
            </Button>
          )}
        </div>
        <code>{cssName}</code>
      </div>
      <div className="tk-style__props">{children}</div>
    </li>
  );
}
