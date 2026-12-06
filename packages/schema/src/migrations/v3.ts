import * as Y from "yjs";
import { layoutObjectList } from "../ydoc/accessors";
import { ProjectMetaYShape } from "../ydoc/project-shapes";

/**
 * Version 2 to 3: project breakpoints become Y.Maps inside their Y.Array, so editing one field of
 * a breakpoint never replaces the whole entry and concurrent edits of the same breakpoint merge
 * field by field instead of leaving two entries with the same id.
 */
export function migrateToV3(doc: Y.Doc): void {
  const settings = doc.getMap("meta").get("settings");
  if (!(settings instanceof Y.Map)) return;
  layoutObjectList(settings, "breakpoints", ProjectMetaYShape.fields.settings.fields.breakpoints);
}
