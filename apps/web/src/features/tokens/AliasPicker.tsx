import { resolveValue } from "@virta/tokens";
import { useMemo, useState, type ReactElement } from "react";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Popover, Search, Swatch } from "../../ui";
import { useEditor } from "./editor-context";
import type { VarId, Variable, VariableScope, VariableType } from "@virta/schema";

/** Longest candidate list rendered at once; the search narrows the rest. */
const MAX_CANDIDATES = 120;

function inScope(variable: Variable, scopes: readonly VariableScope[] | undefined): boolean {
  if (!scopes || !variable.scopes || variable.scopes.length === 0) return true;
  return variable.scopes.some((scope) => scopes.includes(scope));
}

type Props = {
  title: string;
  /** Variable types that can be picked. */
  types: readonly VariableType[];
  /** Only variables scoped to one of these (or to everything) are offered; all when omitted. */
  scopes?: readonly VariableScope[];
  /** A variable that cannot be picked (the one being edited). */
  excludeId?: VarId;
  /** The variable the value is bound to now, marked in the list. */
  current?: VarId;
  /** The element that opens the picker (the alias pill or the link button). */
  trigger: ReactElement;
  onPick: (target: VarId) => void;
  /** Offered when `current` is set: turns the binding into a literal. */
  onDetach: () => void;
  detachLabel?: string;
  /** Also offers the variables of linked libraries (M5-14): aliases of project variables. */
  linkedTargets?: boolean;
};

/**
 * Popover to bind a value to a variable, filtered by type and scope, with search. When the value
 * already is bound, the list marks it and offers to detach it into a literal.
 */
export function AliasPicker({
  title,
  types,
  scopes,
  excludeId,
  current,
  trigger,
  onPick,
  onDetach,
  detachLabel,
  linkedTargets = false,
}: Props) {
  const t = useT("tokens");
  const { tokens, all, index } = useEditor();
  const source = linkedTargets ? all : tokens;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const candidates = useMemo(() => {
    if (!open) return [];
    const needle = query.trim().toLowerCase();
    const list: { variable: Variable; collection: string }[] = [];
    for (const collection of Object.values(source.collections)) {
      for (const candidate of Object.values(collection.variables)) {
        if (!types.includes(candidate.type) || candidate.id === excludeId) continue;
        if (!inScope(candidate, scopes)) continue;
        if (
          needle !== "" &&
          !candidate.name.toLowerCase().includes(needle) &&
          !collection.name.toLowerCase().includes(needle)
        ) {
          continue;
        }
        list.push({ variable: candidate, collection: collection.name });
      }
    }
    return list.sort((a, b) => a.variable.name.localeCompare(b.variable.name));
  }, [open, query, source, types, scopes, excludeId]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      trigger={trigger}
      title={title}
      className="tk-picker"
    >
      <div className="tk-picker__search">
        <Search
          label={t("alias.find")}
          placeholder={t("alias.search")}
          value={query}
          autoFocus
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      </div>
      <ul className="tk-picker__list v-scroll" aria-label={t("alias.list")}>
        {candidates.slice(0, MAX_CANDIDATES).map(({ variable: candidate, collection }) => {
          const value = resolveValue(index, candidate.id);
          return (
            <li key={candidate.id}>
              <button
                type="button"
                className="tk-pick"
                aria-current={candidate.id === current ? "true" : undefined}
                onClick={() => {
                  onPick(candidate.id);
                  close();
                }}
              >
                {candidate.type === "color" && typeof value === "string" ? (
                  <Swatch color={value} aria-hidden="true" />
                ) : null}
                <span className="v-ellipsis">{candidate.name}</span>
                <code>{collection}</code>
              </button>
            </li>
          );
        })}
        {candidates.length === 0 ? <li className="tk-picker__empty">{t("alias.none")}</li> : null}
        {candidates.length > MAX_CANDIDATES ? (
          <li className="tk-picker__empty">
            {t("alias.refine", { count: candidates.length - MAX_CANDIDATES })}
          </li>
        ) : null}
      </ul>
      {current ? (
        <div className="tk-picker__foot">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onDetach();
              close();
            }}
          >
            <Icon name="detach" />
            {detachLabel ?? t("alias.detach")}
          </Button>
        </div>
      ) : null}
    </Popover>
  );
}
