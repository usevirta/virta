import { resolveValue } from "@virta/tokens";
import { useT } from "../../../i18n/hooks";
import { Field, Icon, Swatch } from "../../../ui";
import { AliasPicker } from "../AliasPicker";
import { useEditor } from "../editor-context";
import type { Binding, Parser } from "./style-model";
import type { Bindable } from "@virta/schema";
import type { ReactElement } from "react";

type Props = {
  /** Accessible name of the field, unique in the list. */
  label: string;
  /** Short text before the value. */
  pre?: string;
  value: Bindable<string | number>;
  binding: Binding;
  /** Turns the typed text into a value, or `undefined` when it is not valid. */
  parse: Parser;
  /** `tokens:errors` key shown when the text does not parse. */
  invalidKey: string;
  color?: boolean;
  onChange: (next: Bindable<string | number>) => void;
};

/**
 * A style field that is a literal or a variable. The picker lists the variables of the types and
 * scopes the field accepts; a bound field shows the variable and can be detached into its value.
 */
export function BindableField({
  label,
  pre,
  value,
  binding,
  parse,
  invalidKey,
  color,
  onChange,
}: Props) {
  const t = useT("tokens");
  const { index, readOnly, fail } = useEditor();
  const bound = typeof value === "object" ? value.var : undefined;
  const entry = bound ? index.get(bound) : undefined;
  const literal = bound ? resolveValue(index, bound) : value;
  const text = typeof literal === "object" ? "" : String(literal ?? "");

  const picker = (trigger: ReactElement) => (
    <AliasPicker
      title={t("styles.pick", { label })}
      types={binding.types}
      scopes={binding.scopes}
      current={bound}
      detachLabel={t("styles.detach")}
      trigger={trigger}
      onPick={(id) => {
        onChange({ var: id });
      }}
      onDetach={() => {
        const next = typeof literal === "string" || typeof literal === "number" ? literal : "";
        onChange(next);
      }}
    />
  );

  if (bound) {
    const pill = (
      <>
        {color && typeof literal === "string" ? (
          <Swatch color={literal} aria-hidden="true" />
        ) : null}
        <span className="v-ellipsis">{entry ? entry.variable.name : t("value.missing")}</span>
      </>
    );
    return (
      <span className="tk-bound">
        {pre ? <span className="v-label">{pre}</span> : null}
        {readOnly ? (
          <span
            className="tk-alias"
            aria-label={t("styles.boundTo", {
              label,
              name: entry?.variable.name ?? t("value.missing"),
            })}
          >
            {pill}
          </span>
        ) : (
          picker(
            <button
              type="button"
              className="tk-alias"
              aria-label={t("styles.boundTo", {
                label,
                name: entry?.variable.name ?? t("value.missing"),
              })}
            >
              {pill}
            </button>,
          )
        )}
      </span>
    );
  }

  return (
    <span className="tk-bound">
      <Field
        pre={pre}
        key={text}
        aria-label={label}
        defaultValue={text}
        readOnly={readOnly}
        spellCheck={false}
        onBlur={(event) => {
          if (readOnly || event.target.value === text) return;
          const parsed = parse(event.target.value);
          if (parsed === undefined) {
            event.target.value = text;
            fail(invalidKey);
            return;
          }
          onChange(parsed);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            event.currentTarget.value = text;
            event.currentTarget.blur();
          }
        }}
      />
      {readOnly
        ? null
        : picker(
            <button
              type="button"
              className="tk-link tk-link--on"
              aria-label={t("styles.bind", { label })}
            >
              <Icon name="link" size="sm" />
            </button>,
          )}
    </span>
  );
}
