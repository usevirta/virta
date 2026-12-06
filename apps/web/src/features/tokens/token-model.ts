import { DomainError, type Collection, type TokenSet, type Variable } from "@virta/schema";
import type { TokenDependents } from "@virta/tokens";

/** Above this many variables in a collection the table renders only the rows in view. */
export const VIRTUALIZE_ABOVE = 200;
export const VARIABLE_ROW_HEIGHT = 40;
export const GROUP_ROW_HEIGHT = 30;

export const VARIABLE_TYPES = ["color", "number", "string", "boolean"] as const;

export type TableRow =
  | { kind: "group"; key: string; path: string; count: number; collapsed: boolean }
  | { kind: "variable"; key: string; variable: Variable; group: string; leaf: string };

/** Parent path of a hierarchical name: `color/brand/primary` is in `color/brand`. */
export function groupOf(name: string): string {
  const at = name.lastIndexOf("/");
  return at < 0 ? "" : name.slice(0, at);
}

export function leafOf(name: string): string {
  return name.slice(name.lastIndexOf("/") + 1);
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function sortedVariables(collection: Collection): Variable[] {
  return Object.values(collection.variables).sort((a, b) => collator.compare(a.name, b.name));
}

export function matchesQuery(variable: Variable, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return (
    variable.name.toLowerCase().includes(needle) ||
    (variable.description?.toLowerCase().includes(needle) ?? false)
  );
}

/**
 * Flat list of table rows: group headings followed by their variables. While searching, only
 * matching variables show and every group stays open so no match is hidden by a collapsed one.
 */
export function buildRows(
  collection: Collection,
  query: string,
  collapsed: ReadonlySet<string>,
): TableRow[] {
  const searching = query.trim() !== "";
  const groups = new Map<string, Variable[]>();
  for (const variable of sortedVariables(collection)) {
    if (!matchesQuery(variable, query)) continue;
    const group = groupOf(variable.name);
    const list = groups.get(group);
    if (list) list.push(variable);
    else groups.set(group, [variable]);
  }
  const rows: TableRow[] = [];
  for (const [group, variables] of [...groups].sort(([a], [b]) => collator.compare(a, b))) {
    const isCollapsed = !searching && collapsed.has(group);
    if (group !== "") {
      rows.push({
        kind: "group",
        key: `group:${group}`,
        path: group,
        count: variables.length,
        collapsed: isCollapsed,
      });
    }
    if (isCollapsed) continue;
    for (const variable of variables) {
      rows.push({
        kind: "variable",
        key: variable.id,
        variable,
        group,
        leaf: leafOf(variable.name),
      });
    }
  }
  return rows;
}

export function rowHeight(row: TableRow): number {
  return row.kind === "group" ? GROUP_ROW_HEIGHT : VARIABLE_ROW_HEIGHT;
}

/** Start offset of every row plus the total height, for windowing. */
export function rowOffsets(rows: readonly TableRow[]): number[] {
  const offsets: number[] = [];
  let top = 0;
  for (const row of rows) {
    offsets.push(top);
    top += rowHeight(row);
  }
  offsets.push(top);
  return offsets;
}

/** Index range of the rows that intersect the viewport, widened by `overscan` rows. */
export function visibleRange(
  offsets: readonly number[],
  scrollTop: number,
  viewport: number,
  overscan = 6,
): { start: number; end: number } {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((offsets[mid] ?? 0) <= scrollTop) low = mid;
    else high = mid - 1;
  }
  let end = low;
  while (end < count && (offsets[end] ?? 0) < scrollTop + viewport) end += 1;
  return { start: Math.max(0, low - overscan), end: Math.min(count, end + overscan) };
}

/** Next free `new-variable`, `new-variable-2`, ... name inside a group. */
export function freshVariableName(collection: Collection, group: string): string {
  const taken = new Set(Object.values(collection.variables).map((v) => v.name.toLowerCase()));
  const prefix = group === "" ? "" : `${group}/`;
  let candidate = `${prefix}new-variable`;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) {
    candidate = `${prefix}new-variable-${n}`;
  }
  return candidate;
}

export function variableCount(tokens: TokenSet): number {
  return Object.values(tokens.collections).reduce(
    (sum, collection) => sum + Object.keys(collection.variables).length,
    0,
  );
}

/** What the editor shows for a failed operation. */
export type OpFailure =
  { kind: "dependents"; dependents: TokenDependents } | { kind: "message"; key: string };

function hasDependents(details: unknown): details is { dependents: TokenDependents } {
  return typeof details === "object" && details !== null && "dependents" in details;
}

const VALIDATION_KEYS: Record<string, string> = {
  type_mismatch: "typeMismatch",
  alias_cycle: "aliasCycle",
  invalid_css_name: "invalidCssName",
  empty_name: "emptyName",
  invalid_name: "invalidName",
  last_mode: "lastMode",
  unsafe_value: "invalidValue",
};

/** Maps a thrown domain error to a key of the `tokens` catalog (or a delete conflict). */
export function describeFailure(error: unknown): OpFailure {
  if (!(error instanceof DomainError)) return { kind: "message", key: "unknown" };
  if (error.code === "conflict") {
    if (hasDependents(error.details)) {
      return { kind: "dependents", dependents: error.details.dependents };
    }
    return { kind: "message", key: "nameTaken" };
  }
  if (error.code === "validation") {
    const issues = (error.details as { issues?: { code: string }[] } | undefined)?.issues;
    const code = issues?.[0]?.code ?? "";
    return { kind: "message", key: VALIDATION_KEYS[code] ?? "invalidValue" };
  }
  if (error.code === "not_found") return { kind: "message", key: "notFound" };
  return { kind: "message", key: "unknown" };
}

export function dependentCount(dependents: TokenDependents): number {
  return dependents.variables.length + dependents.styles.length;
}
