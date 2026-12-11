import { cssName, indexVariables, resolveValue } from "@virta/tokens";
import { useMemo, useState } from "react";
import { useTokenSet } from "../../features/tokens/use-token-set";
import { useT } from "../../i18n/hooks";
import { useLeftPanel } from "../../panels/left/left-context";
import { Button, Icon, Popover, Search, Swatch } from "../../ui";
import { candidateVariables, scopeType, varReference } from "./token-binding";
import type { TokenSet, VariableScope, VariableType } from "@virta/schema";
import "./token-picker.css";

/** Scopes whose numbers are lengths in pixels. */
const PX_SCOPES: ReadonlySet<VariableScope> = new Set(["radius", "gap", "spacing", "size"]);

type Props = {
  /** What the value is used for: picks the variable type and filters by variable scope. */
  scope: VariableScope;
  /** The variable type offered, when the scope takes several (an effect's color). */
  type?: VariableType;
  /** Accessible name of the button and title of the list. */
  label: string;
  /** The value now: its variable is marked in the list. */
  current?: string;
  disabled?: boolean;
  /** Called with `var(--name)` of the picked variable. */
  onPick: (value: string) => void;
};

/** The project's token set, empty outside a project. */
export function useProjectTokens(): TokenSet {
  return useTokenSet(useLeftPanel()?.project ?? null);
}

/**
 * "Bind to variable" (mock `E.tokenPicker`, `.ed-tokbtn`): a button opening the project's
 * variables that fit the field, grouped by collection, with search; picking one writes its
 * `var(--name)`.
 */
export function TokenPicker({ scope, type, label, current, disabled, onPick }: Props) {
  const t = useT("common");
  const tokens = useProjectTokens();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const index = useMemo(() => indexVariables(tokens), [tokens]);
  const groups = useMemo(
    () => (open ? candidateVariables(tokens, scope, query, type) : []),
    [open, tokens, scope, query, type],
  );
  const bound = varReference(current);
  const color = (type ?? scopeType(scope)) === "color";
  const withUnit = (value: string) => (value !== "" && PX_SCOPES.has(scope) ? `${value}px` : value);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      placement="left-start"
      offset={12}
      aria-label={label}
      className="vt-picker"
      trigger={
        <Button
          icon
          variant="ghost"
          size="sm"
          className="vt-tokbtn"
          aria-label={label}
          tip={label}
          disabled={disabled}
        >
          <Icon name="variable" size="sm" />
        </Button>
      }
    >
      <div className="vt-picker__search">
        <Search
          label={t("design.token.search")}
          placeholder={t("design.token.search")}
          value={query}
          autoFocus
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      </div>
      <div className="vt-picker__list v-scroll">
        {groups.map(({ collection, variables }) => (
          <div key={collection} role="group" aria-label={collection}>
            <div className="v-menu__label">{collection}</div>
            {variables.map((variable) => {
              const value = resolveValue(index, variable.id);
              const property = cssName(variable);
              const shown = value === undefined ? "" : String(value);
              return (
                <button
                  key={variable.id}
                  type="button"
                  className="vt-pick"
                  aria-current={bound === property ? "true" : undefined}
                  onClick={() => {
                    onPick(`var(${property})`);
                    setOpen(false);
                    setQuery("");
                  }}
                >
                  {color && typeof value === "string" ? (
                    <Swatch color={value} aria-hidden="true" />
                  ) : typeof value === "number" ? (
                    <span className="vt-pick__num">{shown}</span>
                  ) : null}
                  <span className="v-ellipsis">{variable.name}</span>
                  <code>{color ? shown.toUpperCase() : withUnit(shown)}</code>
                </button>
              );
            })}
          </div>
        ))}
        {groups.length === 0 ? <p className="vt-picker__empty">{t("design.token.none")}</p> : null}
      </div>
    </Popover>
  );
}
