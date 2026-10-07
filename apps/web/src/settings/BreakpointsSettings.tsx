import { useState } from "react";
import { useYValue } from "../collab/useYValue";
import {
  addBreakpoint,
  readBreakpointSettings,
  removeBreakpoint,
  sameBreakpointSettings,
  setDefaultBreakpoint,
  updateBreakpoint,
  type BreakpointError,
  type BreakpointPatch,
  type BreakpointResult,
  type BreakpointSettings,
} from "../doc/breakpoint-ops";
import { useT } from "../i18n/hooks";
import { Button, Icon, useToast } from "../ui";
import { BreakpointRow } from "./BreakpointRow";
import type { ProjectDocAccessor } from "@virta/schema";
import "./settings.css";

type Props = { project: ProjectDocAccessor; readOnly: boolean };

const EMPTY: BreakpointSettings = { breakpoints: [], defaultBreakpointId: "" };

/** First "Breakpoint N" whose name no breakpoint uses. */
function nextName(prefix: string, names: readonly string[]): string {
  const taken = new Set(names.map((name) => name.toLowerCase()));
  for (let n = names.length + 1; ; n++) {
    if (!taken.has(`${prefix} ${n}`.toLowerCase())) return `${prefix} ${n}`;
  }
}

/**
 * Breakpoints of the project (02 · ProjectSettings): the widths frames take when they are created
 * from a page. Add, rename, set width and optional height, choose the default. Frames bound to a
 * breakpoint follow its width as it changes.
 */
export function BreakpointsSettings({ project, readOnly }: Props) {
  const t = useT("common");
  const toast = useToast();
  const settings =
    useYValue(project.meta.y, () => readBreakpointSettings(project), sameBreakpointSettings) ??
    EMPTY;
  const [errors, setErrors] = useState<Record<string, BreakpointError>>({});
  const [added, setAdded] = useState<string | null>(null);

  const report = (id: string, result: BreakpointResult) => {
    setErrors((current) => {
      const next = { ...current };
      delete next[id];
      return result.ok ? next : { ...next, [id]: result.error };
    });
    return result.ok;
  };

  const widest = Math.max(1, ...settings.breakpoints.map((entry) => entry.width));
  const byWidth = [...settings.breakpoints].sort((a, b) => b.width - a.width);

  const add = () => {
    const name = nextName(
      t("settings.breakpoints.newName"),
      settings.breakpoints.map((entry) => entry.name),
    );
    const result = addBreakpoint(project, { name, width: 1024 });
    if (result.ok && result.id) setAdded(result.id);
  };

  const remove = (id: string, name: string) => {
    if (report(id, removeBreakpoint(project, id))) {
      toast({ message: t("settings.breakpoints.removed", { name }), icon: "trash" });
    }
  };

  return (
    <>
      <div className="ws-sh">
        <h3 className="v-h2">{t("settings.breakpoints.title")}</h3>
        <p className="v-muted">{t("settings.breakpoints.body")}</p>
      </div>
      <div className="bp">
        <div className="bp-row bp-row--head" aria-hidden="true">
          <span>{t("settings.breakpoints.name")}</span>
          <span>{t("settings.breakpoints.width")}</span>
          <span>{t("settings.breakpoints.height")}</span>
          <span>{t("settings.breakpoints.default")}</span>
          <span />
        </div>
        {settings.breakpoints.map((entry) => (
          <BreakpointRow
            key={entry.id}
            breakpoint={entry}
            isDefault={entry.id === settings.defaultBreakpointId}
            onlyOne={settings.breakpoints.length < 2}
            readOnly={readOnly}
            error={errors[entry.id]}
            focusName={added === entry.id}
            onChange={(patch: BreakpointPatch) => {
              report(entry.id, updateBreakpoint(project, entry.id, patch));
            }}
            onDefault={() => {
              report(entry.id, setDefaultBreakpoint(project, entry.id));
            }}
            onRemove={() => {
              remove(entry.id, entry.name);
            }}
          />
        ))}
      </div>
      <ul className="bp-ruler" aria-hidden="true">
        {byWidth.map((entry) => (
          <li key={entry.id} className="bp-ruler__row">
            <span className="bp-ruler__name v-ellipsis">{entry.name}</span>
            <span className="bp-ruler__track">
              <i
                className={entry.id === settings.defaultBreakpointId ? "is-def" : undefined}
                style={{ width: `${Math.max(4, (entry.width / widest) * 100)}%` }}
              />
            </span>
            <span className="v-num v-muted">
              {entry.height ? `${entry.width} × ${entry.height}` : entry.width}
            </span>
          </li>
        ))}
      </ul>
      <Button size="sm" disabled={readOnly} onClick={add}>
        <Icon name="plus" />
        {t("settings.breakpoints.add")}
      </Button>
    </>
  );
}
