import { projectDoc, readComponents } from "../ydoc";
import type { ComponentSource } from "../doc";
import type * as Y from "yjs";

export type TokenEntryType = "variable" | "textStyle" | "effectStyle" | "gridStyle";

export type Entry = { name: string; tag?: string; type?: TokenEntryType; content: string };

/** What a library state is compared by: each component and token, serialized. */
export type LibraryState = {
  components: Map<string, Entry>;
  tokens: Map<string, Entry>;
};

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const nameOf = (value: unknown, fallback: string) => {
  const name = record(value)["name"];
  return typeof name === "string" && name !== "" ? name : fallback;
};

/** Stable serialization: object keys sorted, so the order of a Y.Map never counts as a change. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The comparable state of a library document (laid out like a project document), with the
 * sources of its components by component id: a component counts as changed when its metadata or
 * its template, css or js changed. A component without a source compares as empty.
 */
export function libraryState(
  doc: Y.Doc,
  sources: ReadonlyMap<string, ComponentSource>,
): LibraryState {
  const project = projectDoc(doc);
  const components = new Map<string, Entry>();
  for (const component of readComponents(project)) {
    const source = sources.get(component.id) ?? { template: "", css: "", js: "" };
    components.set(component.id, {
      name: component.name,
      tag: component.tag,
      content: stable({ component, source }),
    });
  }
  const tokens = new Map<string, Entry>();
  const set = record(project.tokens.toJSON());
  for (const [collectionId, collection] of Object.entries(record(set["collections"]))) {
    for (const [variableId, variable] of Object.entries(record(record(collection)["variables"]))) {
      tokens.set(`variable:${collectionId}:${variableId}`, {
        type: "variable",
        name: nameOf(variable, variableId),
        content: stable(variable),
      });
    }
  }
  const styles: [string, TokenEntryType][] = [
    ["textStyles", "textStyle"],
    ["effectStyles", "effectStyle"],
    ["gridStyles", "gridStyle"],
  ];
  for (const [key, type] of styles) {
    for (const [id, style] of Object.entries(record(set[key]))) {
      tokens.set(`${type}:${id}`, { type, name: nameOf(style, id), content: stable(style) });
    }
  }
  return { components, tokens };
}
