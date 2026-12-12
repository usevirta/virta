import {
  cssName,
  isAlias,
  isSafeColor,
  numberUnit,
  resolveValue,
  setAlias,
  setValue,
  renameVariable,
} from "@virta/tokens";
import { useEffect, useRef, type KeyboardEvent, type ReactElement } from "react";
import { useT } from "../../i18n/hooks";
import { Icon, Swatch, Toggle, type IconName } from "../../ui";
import { AliasPicker } from "./AliasPicker";
import { useEditor } from "./editor-context";
import { VariableSettings } from "./VariableSettings";
import type { Collection, Mode, Variable } from "@virta/schema";

const TYPE_ICON: Record<Variable["type"], IconName> = {
  color: "fill",
  number: "radius",
  string: "type",
  boolean: "check",
};

/** Commits a text field on Enter and restores it on Escape; both leave the field. */
function endEdit(event: KeyboardEvent<HTMLInputElement>, original: string) {
  if (event.key === "Enter") event.currentTarget.blur();
  if (event.key === "Escape") {
    event.currentTarget.value = original;
    event.currentTarget.blur();
  }
}

type CellProps = { collection: Collection; variable: Variable; mode: Mode };

function ValueCell({ collection, variable, mode }: CellProps) {
  const t = useT("tokens");
  const { project, index, linked, readOnly, run, fail } = useEditor();
  const raw = variable.values[mode.id] ?? variable.values[collection.defaultModeId];
  const label = t("value.label", { variable: variable.name, mode: mode.name });
  const write = (value: string | number | boolean) => {
    run(() => {
      setValue(project, collection.id, variable.id, mode.id, value, "user");
    });
  };

  const aliasTrigger = (
    <button
      type="button"
      className="tk-link"
      aria-label={t("value.aliasTo", { variable: variable.name, mode: mode.name })}
      disabled={readOnly}
    >
      <Icon name="link" size="sm" />
    </button>
  );
  const picker = (trigger: ReactElement) => (
    <AliasPicker
      title={t("alias.title", { name: variable.name })}
      types={[variable.type]}
      excludeId={variable.id}
      current={isAlias(raw) ? raw.alias : undefined}
      trigger={trigger}
      linkedTargets
      onPick={(target) => {
        run(() => {
          setAlias(
            project,
            collection.id,
            variable.id,
            mode.id,
            target,
            "user",
            linked.map((library) => library.tokens),
          );
        });
      }}
      onDetach={() => {
        const literal = resolveValue(index, variable.id, { [collection.id]: mode.id });
        if (literal !== undefined) write(literal);
      }}
    />
  );

  if (isAlias(raw)) {
    const target = index.get(raw.alias);
    const resolved = resolveValue(index, raw.alias);
    const pill = (
      <>
        {variable.type === "color" && typeof resolved === "string" ? (
          <Swatch color={resolved} aria-hidden="true" />
        ) : null}
        <span className="v-ellipsis">{target ? target.variable.name : t("value.missing")}</span>
      </>
    );
    if (readOnly) {
      return (
        <span className="tk-alias" aria-label={label}>
          {pill}
        </span>
      );
    }
    return picker(
      <button type="button" className="tk-alias" aria-label={t("value.aliasOf", { label })}>
        {pill}
      </button>,
    );
  }

  const original = String(raw ?? "");
  if (variable.type === "boolean") {
    return (
      <div className="tk-cell">
        <Toggle
          label={label}
          checked={raw === true}
          disabled={readOnly}
          onChange={(event) => {
            write(event.target.checked);
          }}
        />
        <span className="v-micro v-muted">{raw === true ? t("value.true") : t("value.false")}</span>
        {readOnly ? null : picker(aliasTrigger)}
      </div>
    );
  }

  if (readOnly) {
    return (
      <div className="tk-cell" aria-label={label} role="group">
        {variable.type === "color" ? <Swatch color={original} aria-hidden="true" /> : null}
        <span className="tk-text v-mono">{original}</span>
        {variable.type === "number" && numberUnit(variable) === "px" ? (
          <span className="v-micro v-muted">{t("value.px")}</span>
        ) : null}
      </div>
    );
  }

  const commit = (text: string) => {
    if (text === original) return;
    if (variable.type === "number") {
      const parsed = Number(text.trim());
      if (text.trim() === "" || !Number.isFinite(parsed)) {
        fail("invalidNumber");
        return;
      }
      write(parsed);
      return;
    }
    if (variable.type === "color" && !isSafeColor(text.trim())) {
      fail("invalidColor");
      return;
    }
    write(variable.type === "color" ? text.trim() : text);
  };

  return (
    <div className="tk-cell">
      {variable.type === "color" ? (
        <label className="tk-color">
          <Swatch color={original} aria-hidden="true" />
          <input
            type="color"
            aria-label={t("value.picker", { variable: variable.name, mode: mode.name })}
            value={/^#[0-9a-f]{6}$/i.test(original) ? original : "#000000"}
            onChange={(event) => {
              write(event.target.value.toUpperCase());
            }}
          />
        </label>
      ) : null}
      <input
        key={original}
        className="tk-input v-mono"
        aria-label={label}
        defaultValue={original}
        inputMode={variable.type === "number" ? "decimal" : undefined}
        spellCheck={false}
        onBlur={(event) => {
          commit(event.target.value);
        }}
        onKeyDown={(event) => {
          endEdit(event, original);
        }}
      />
      {variable.type === "number" && numberUnit(variable) === "px" ? (
        <span className="v-micro v-muted">{t("value.px")}</span>
      ) : null}
      {picker(aliasTrigger)}
    </div>
  );
}

type RowProps = {
  collection: Collection;
  variable: Variable;
  group: string;
  leaf: string;
  /** The row was just created: its name takes focus. */
  focusName: boolean;
};

export function VariableRow({ collection, variable, group, leaf, focusName }: RowProps) {
  const t = useT("tokens");
  const { project, readOnly, run } = useEditor();
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focusName) return;
    nameRef.current?.focus();
    nameRef.current?.select();
  }, [focusName]);

  const rename = (next: string) => {
    const clean = next.trim();
    if (clean === "" || clean === leaf) return;
    run(() => {
      renameVariable(
        project,
        collection.id,
        variable.id,
        group === "" ? clean : `${group}/${clean}`,
        "user",
      );
    });
  };

  return (
    <tr>
      <td className="tk-name">
        <div className="tk-name__in">
          <span className="tk-type" aria-hidden="true" title={t(`types.${variable.type}`)}>
            <Icon name={TYPE_ICON[variable.type]} size="sm" />
          </span>
          {readOnly ? (
            <span className="tk-vname">{leaf}</span>
          ) : (
            <input
              key={leaf}
              ref={nameRef}
              className="tk-input tk-vname"
              aria-label={t("variable.name", { variable: variable.name })}
              defaultValue={leaf}
              spellCheck={false}
              onBlur={(event) => {
                rename(event.target.value);
              }}
              onKeyDown={(event) => {
                endEdit(event, leaf);
              }}
            />
          )}
          <code className="tk-css">{cssName(variable)}</code>
        </div>
      </td>
      {collection.modes.map((mode) => (
        <td key={mode.id}>
          <ValueCell collection={collection} variable={variable} mode={mode} />
        </td>
      ))}
      <td className="tk-actions">
        <VariableSettings collection={collection} variable={variable} />
      </td>
    </tr>
  );
}
