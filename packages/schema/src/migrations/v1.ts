import { toY } from "../ydoc/accessors";
import { LibraryContentYShape, ProjectMetaYShape, TokenSetYShape } from "../ydoc/project-shapes";
import type { YObjectShape } from "../ydoc/accessors";
import type * as Y from "yjs";

const DEFAULT_SETTINGS = {
  breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
  defaultBreakpointId: "desktop",
  visualEditor: { writeTailwind: false },
};
const DEFAULT_LIBRARY_PREFIX = "app";

function ensureFields(map: Y.Map<unknown>, fields: Record<string, unknown>, shape: YObjectShape) {
  for (const [key, entry] of Object.entries(fields)) {
    if (!map.has(key)) map.set(key, toY(entry, shape.fields[key] ?? { kind: "value" }));
  }
}

/** Version 0 to 1: the initial structure of the project document (02 §2). Existing content is kept. */
export function migrateToV1(doc: Y.Doc): void {
  ensureFields(doc.getMap("meta"), { settings: DEFAULT_SETTINGS }, ProjectMetaYShape);
  ensureFields(
    doc.getMap("tokens"),
    { collections: {}, textStyles: {}, effectStyles: {}, gridStyles: {} },
    TokenSetYShape,
  );
  ensureFields(
    doc.getMap("library"),
    { prefix: DEFAULT_LIBRARY_PREFIX, components: {}, iconSets: {} },
    LibraryContentYShape,
  );
  doc.getMap("boards");
  doc.getMap("pages");
  doc.getMap("snapshots");
  doc.getMap("imports");
}
