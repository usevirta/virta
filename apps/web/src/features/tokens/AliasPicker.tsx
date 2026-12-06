import { resolveValue } from "@virta/tokens";
import { useMemo, useState, type ReactElement } from "react";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Popover, Search, Swatch } from "../../ui";
import { useEditor } from "./editor-context";
import type { ModeId, Variable } from "@virta/schema";

/** Longest candidate list rendered at once; the search narrows the rest. */
const MAX_CANDIDATES = 120;

type Props = {
  variable: Variable;
  modeId: ModeId;
  /** The element that opens the picker (the alias pill or the link button). */
  trigger: ReactElement;
  onPick: (target: Variable["id"]) => void;
  onDetach: () => void;
};

/**
 * Popover to alias a mode value to another variable of the same type, with search. When the value
 * already is an alias, the list marks it and offers to detach it into a literal.
 */
export function AliasPicker({ variable, modeId, trigger, onPick, onDetach }: Props) {
  const t = useT("tokens");
  const { tokens, index } = useEditor();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const raw = variable.values[modeId];
  const current = typeof raw === "object" ? raw.alias : undefined;

  const candidates = useMemo(() => {
    if (!open) return [];
    const needle = query.trim().toLowerCase();
    const list: { variable: Variable; collection: string }[] = [];
    for (const collection of Object.values(tokens.collections)) {
      for (const candidate of Object.values(collection.variables)) {
        if (candidate.type !== variable.type || candidate.id === variable.id) continue;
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
  }, [open, query, tokens, variable.id, variable.type]);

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
      title={t("alias.title", { name: variable.name })}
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
            {t("alias.detach")}
          </Button>
        </div>
      ) : null}
    </Popover>
  );
}
