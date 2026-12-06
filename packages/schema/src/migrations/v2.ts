import * as Y from "yjs";
import { layoutObjectList } from "../ydoc/accessors";
import { CollectionYShape, EffectStyleYShape } from "../ydoc/project-shapes";

function entries(parent: Y.Map<unknown>, key: string): Y.Map<unknown>[] {
  const record = parent.get(key);
  if (!(record instanceof Y.Map)) return [];
  return [...record.values()].filter((entry): entry is Y.Map<unknown> => entry instanceof Y.Map);
}

/**
 * Version 1 to 2: token modes and the effects of effect styles become Y.Maps inside their
 * Y.Array, so renaming a mode or editing one effect field never replaces the whole item.
 */
export function migrateToV2(doc: Y.Doc): void {
  const tokens = doc.getMap("tokens");
  for (const collection of entries(tokens, "collections")) {
    layoutObjectList(collection, "modes", CollectionYShape.fields.modes);
  }
  for (const style of entries(tokens, "effectStyles")) {
    layoutObjectList(style, "effects", EffectStyleYShape.fields.effects);
  }
}
