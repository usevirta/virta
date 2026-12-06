import * as Y from "yjs";
import { toY } from "../ydoc/accessors";
import { CollectionYShape, EffectStyleYShape } from "../ydoc/project-shapes";
import type { YObjectListShape } from "../ydoc/accessors";

function isPlainObject(item: unknown): item is Record<string, unknown> {
  return (
    typeof item === "object" &&
    item !== null &&
    !Array.isArray(item) &&
    !(item instanceof Y.AbstractType) &&
    !(item instanceof Uint8Array)
  );
}

/**
 * Lays out `key` of `owner` as a Y.Array of Y.Maps. Plain object entries are replaced in place by
 * a shared map; entries that already are shared maps are never touched (other peers may be editing
 * them) and entries that are not objects are kept as they are.
 */
function toObjectList(owner: Y.Map<unknown>, key: string, shape: YObjectListShape) {
  const raw = owner.get(key);
  if (Array.isArray(raw)) {
    const items: readonly unknown[] = raw;
    const array = new Y.Array<unknown>();
    array.push(items.map((item) => (isPlainObject(item) ? toY(item, shape.of) : item)));
    owner.set(key, array);
    return;
  }
  if (!(raw instanceof Y.Array)) return;
  for (let index = raw.length - 1; index >= 0; index -= 1) {
    const item: unknown = raw.get(index);
    if (!isPlainObject(item)) continue;
    raw.delete(index, 1);
    raw.insert(index, [toY(item, shape.of)]);
  }
}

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
    toObjectList(collection, "modes", CollectionYShape.fields.modes);
  }
  for (const style of entries(tokens, "effectStyles")) {
    toObjectList(style, "effects", EffectStyleYShape.fields.effects);
  }
}
