import * as Y from "yjs";
import { layoutObjectList } from "../ydoc/accessors";
import { SnapshotYShape } from "../ydoc/project-shapes";

/** Lay out snapshot action fields before clients open the document for target repair. */
export function migrateToV11(doc: Y.Doc): void {
  for (const snapshot of doc.getMap("snapshots").values()) {
    if (snapshot instanceof Y.Map)
      layoutObjectList(snapshot, "actions", SnapshotYShape.fields.actions);
  }
}
