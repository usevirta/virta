import * as Y from "yjs";
import { newId } from "../doc/ids";
import {
  byOrderThenId,
  COMPONENT_ITEM_KEYS,
  COMPONENT_ITEM_KINDS,
  COMPONENT_LEGACY_PREVIEW_KEY,
  COMPONENT_LEGACY_SYNC_KEY,
  COMPONENT_PREVIEW_KEY,
  itemOrderOf,
  orderKeyOf,
} from "../doc/library";
import { keysBetween, zTag } from "../ops/z-order";

/*
 * Version 5 to 6: the props, slots and variant axes of the project library's components move from
 * lists (replaced whole, so two peers editing different props lost one edit) to items keyed by id
 * with a fractional `order` key, merged field by field; preview snapshots move from a list to a
 * membership map of snapshot id to order key. The keyed forms live under their own keys (see
 * `COMPONENT_ITEM_KEYS`), next to the lists, which stay as they are.
 *
 * A version 5 peer (an old tab, or edits it queued offline) keeps writing the lists after the
 * migration, as whole values. The server reconciles each such write into the keyed items against a
 * baseline (the list as last reconciled, with the item id of each entry, in `legacySync`): only
 * what the peer changed relative to the baseline is applied, item by item and field by field, so
 * edits made meanwhile by version 6 peers on other items or fields survive, in whatever order the
 * updates reach the server. Entries are matched to baseline entries by name, then by position.
 * A version 5 peer removing an optional list (`variants`, `previewSnapshotIds`) clears it.
 *
 * Deployment assumption: one collab server instance holds a given document at a time (documents
 * are routed by name), so the migration and the reconciliation each have a single writer. Two
 * instances loading the same version 5 document at once would each create keyed maps and
 * baselines with their own item ids, and on merge one map would win; the version 4 and version 5
 * migrations share this assumption.
 */

type Baseline = { list: unknown[]; ids: (string | null)[] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const toJSON = (entry: unknown): unknown => (entry instanceof Y.Map ? entry.toJSON() : entry);
const nameOf = (item: unknown): unknown => (isPlainObject(item) ? item["name"] : undefined);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function readBaseline(sync: Y.Map<unknown>, key: string): Baseline {
  const stored: unknown = sync.get(key);
  if (isPlainObject(stored) && Array.isArray(stored["list"]) && Array.isArray(stored["ids"])) {
    return { list: stored["list"] as unknown[], ids: stored["ids"] as (string | null)[] };
  }
  return { list: [], ids: [] };
}

/**
 * The list a version 5 peer stores under `key`: a removed list reads as empty (it cleared an
 * optional list), anything else that is not a list is left alone (null).
 */
function legacyList(component: Y.Map<unknown>, key: string): unknown[] | null {
  const legacy: unknown = component.get(key);
  if (legacy === undefined) return [];
  return Array.isArray(legacy) ? (legacy as unknown[]) : null;
}

/** A map stored under `key` of `owner`, created (once, by the server) when missing. */
function ownMap(owner: Y.Map<unknown>, key: string): Y.Map<unknown> | null {
  const stored: unknown = owner.get(key);
  if (stored instanceof Y.Map) return stored;
  if (stored !== undefined) return null;
  const map = new Y.Map<unknown>();
  owner.set(key, map);
  return map;
}

/** Ids of a keyed map in display order. */
function orderOf(map: Y.Map<unknown>, orderOfEntry: (entry: unknown) => string): string[] {
  return [...map.entries()]
    .map(([id, entry]) => ({ id, order: orderOfEntry(entry) }))
    .sort(byOrderThenId)
    .map(({ id }) => id);
}

/**
 * A key placing an entry right after `after` (null: first) among the others, between its
 * neighbours; equal neighbours (written badly) leave no gap, so it goes after the lower one.
 */
function keyAfter(
  map: Y.Map<unknown>,
  orderOfEntry: (entry: unknown) => string,
  moving: string,
  after: string | null,
  tag: string,
): string {
  // Entries without a key yet (being placed) do not bound the gap.
  const ids = orderOf(map, orderOfEntry).filter(
    (id) => id !== moving && orderOfEntry(map.get(id)) !== "",
  );
  const at = after === null ? 0 : ids.indexOf(after) + 1;
  const key = (id: string | undefined) => (id === undefined ? null : orderOfEntry(map.get(id)));
  const low = at === 0 ? "" : (key(ids[at - 1]) ?? "");
  let high = key(ids[at]);
  if (high !== null && high <= low) high = null;
  return keysBetween(low, high, 1, tag)[0] ?? "V";
}

/**
 * Matches each entry of `next` to a baseline entry: by name first, then by position for an entry
 * whose name no baseline entry has (a rename). Returns the baseline index of each entry, or -1.
 */
function matchEntries(base: readonly unknown[], next: readonly unknown[]): number[] {
  const used = new Set<number>();
  const matches = next.map((item) => {
    const name = nameOf(item);
    if (name === undefined) return -1;
    const index = base.findIndex((other, at) => !used.has(at) && nameOf(other) === name);
    if (index !== -1) used.add(index);
    return index;
  });
  const nextNames = new Set(next.map(nameOf));
  return matches.map((match, index) => {
    if (match !== -1 || !isPlainObject(next[index])) return match;
    const renamed = index < base.length && !used.has(index) && !nextNames.has(nameOf(base[index]));
    if (!renamed) return -1;
    used.add(index);
    return index;
  });
}

/** Applies to an item map the fields an entry changed relative to its baseline entry. */
function applyFields(item: Y.Map<unknown>, before: unknown, after: Record<string, unknown>): void {
  const old = isPlainObject(before) ? before : {};
  const keys = new Set([...Object.keys(old), ...Object.keys(after)]);
  for (const key of keys) {
    if (key === "id" || key === "order" || same(old[key], after[key])) continue;
    if (after[key] === undefined) item.delete(key);
    else item.set(key, after[key]);
  }
}

/**
 * Reconciles the list of `kind` a version 5 peer wrote into the keyed items (see above): entries
 * it added become items, entries it removed are deleted, edited fields are written, and entries
 * it moved take a key after their new predecessor. Updates the baseline.
 */
function reconcileItems(
  component: Y.Map<unknown>,
  sync: Y.Map<unknown>,
  kind: (typeof COMPONENT_ITEM_KINDS)[number],
  tag: string,
): void {
  const items = ownMap(component, COMPONENT_ITEM_KEYS[kind]);
  const next = legacyList(component, kind);
  if (!items || next === null) return;
  const base = readBaseline(sync, kind);
  if (same(base.list, next) && base.ids.length === next.length) return;
  const matches = matchEntries(base.list, next);
  const ids: (string | null)[] = [];
  const kept = new Set<string>();
  next.forEach((entry, index) => {
    if (!isPlainObject(entry)) {
      ids.push(null);
      return;
    }
    const match = matches[index] ?? -1;
    const baseId = match === -1 ? null : (base.ids[match] ?? null);
    // An entry new to the baseline may name an item the keyed map has already (a component a
    // version 6 peer created before a version 5 peer listed it): it joins that item.
    const id =
      baseId ??
      [...items.keys()].find(
        (other) =>
          !base.ids.includes(other) &&
          !kept.has(other) &&
          nameOf(toJSON(items.get(other))) === entry["name"],
      ) ??
      null;
    if (id === null) {
      const fresh = newId();
      const fields = Object.entries(entry).filter(([key]) => key !== "id" && key !== "order");
      // Keyed below, once every entry is known (see `placeInListOrder`).
      items.set(fresh, new Y.Map<unknown>(fields));
      ids.push(fresh);
      kept.add(fresh);
      return;
    }
    ids.push(id);
    kept.add(id);
    const item: unknown = items.get(id);
    // A version 6 peer removed the item meanwhile: the removal wins.
    if (!(item instanceof Y.Map)) return;
    applyFields(item, match === -1 ? item.toJSON() : base.list[match], entry);
  });
  for (const id of base.ids) {
    if (id !== null && !kept.has(id)) items.delete(id);
  }
  const itemOrder = (entry: unknown) => itemOrderOf(toJSON(entry));
  placeInListOrder(items, ids, base.ids, tag, itemOrder, (item, order) => {
    if (item instanceof Y.Map) item.set("order", order);
  });
  sync.set(kind, { list: next, ids });
}

/**
 * Keys the entries of `ids` (the reconciled list) whose predecessor in the list changed since the
 * baseline, or that are new (no key yet), right after that predecessor; others keep their key.
 */
function placeInListOrder(
  map: Y.Map<unknown>,
  ids: readonly (string | null)[],
  baseIds: readonly (string | null)[],
  tag: string,
  orderOfEntry: (entry: unknown) => string,
  setOrder: (entry: unknown, order: string, id: string) => void,
): void {
  const live = (list: readonly (string | null)[]) =>
    list.filter((id): id is string => id !== null && map.has(id));
  const before = live(baseIds);
  const after = live(ids);
  const previous = new Map(before.map((id, index) => [id, before[index - 1] ?? null]));
  after.forEach((id, index) => {
    const predecessor = after[index - 1] ?? null;
    const entry: unknown = map.get(id);
    const isNew = orderOfEntry(entry) === "";
    if (!isNew && previous.get(id) === predecessor) return;
    setOrder(entry, keyAfter(map, orderOfEntry, id, predecessor, tag), id);
  });
}

/**
 * Reconciles a version 5 preview snapshot list into the membership map: added ids join it,
 * removed ids leave it, and ids it moved take a key after their new predecessor.
 */
function reconcilePreview(component: Y.Map<unknown>, sync: Y.Map<unknown>, tag: string): void {
  const preview = ownMap(component, COMPONENT_PREVIEW_KEY);
  const legacy = legacyList(component, COMPONENT_LEGACY_PREVIEW_KEY);
  if (!preview || legacy === null) return;
  const base = readBaseline(sync, COMPONENT_LEGACY_PREVIEW_KEY).list;
  const next = [...new Set(legacy.filter((id): id is string => typeof id === "string"))];
  if (same(base, next)) return;
  for (const id of base) {
    if (typeof id === "string" && !next.includes(id)) preview.delete(id);
  }
  // Placed below with the moved ones (see `placeInListOrder`).
  for (const id of next) if (!base.includes(id) && !preview.has(id)) preview.set(id, "");
  placeInListOrder(preview, next, base as (string | null)[], tag, orderKeyOf, (_, order, id) => {
    preview.set(id, order);
  });
  sync.set(COMPONENT_LEGACY_PREVIEW_KEY, { list: next, ids: next });
}

/** Keys one component: creates the keyed forms and reconciles its lists into them. */
function keyComponent(component: Y.Map<unknown>, tag: string): void {
  const sync = ownMap(component, COMPONENT_LEGACY_SYNC_KEY);
  if (!sync) return;
  for (const kind of COMPONENT_ITEM_KINDS) reconcileItems(component, sync, kind, tag);
  reconcilePreview(component, sync, tag);
  for (const kind of COMPONENT_ITEM_KINDS) ownMap(component, COMPONENT_ITEM_KEYS[kind]);
  ownMap(component, COMPONENT_PREVIEW_KEY);
}

function componentMaps(components: unknown): Y.Map<unknown>[] {
  if (!(components instanceof Y.Map)) return [];
  return [...components.values()].filter(
    (entry): entry is Y.Map<unknown> => entry instanceof Y.Map,
  );
}

/** True when a component has a list not reconciled yet, or misses a keyed form. */
function needsKeying(component: Y.Map<unknown>): boolean {
  const sync: unknown = component.get(COMPONENT_LEGACY_SYNC_KEY);
  if (!(sync instanceof Y.Map)) return true;
  if (
    COMPONENT_ITEM_KINDS.some(
      (kind) => !(component.get(COMPONENT_ITEM_KEYS[kind]) instanceof Y.Map),
    )
  ) {
    return true;
  }
  if (!(component.get(COMPONENT_PREVIEW_KEY) instanceof Y.Map)) return true;
  return [...COMPONENT_ITEM_KINDS, COMPONENT_LEGACY_PREVIEW_KEY].some((key) => {
    const legacy = legacyList(component, key);
    return legacy !== null && !same(readBaseline(sync, key).list, legacy);
  });
}

/**
 * Runs on the server when the document loads, before any client edits: a single writer, so every
 * client binds to the same maps (two clients creating them would make competing maps and one would
 * lose its edits). Running it again changes nothing.
 */
export function migrateToV6(doc: Y.Doc): void {
  for (const component of componentMaps(doc.getMap("library").get("components"))) {
    keyComponent(component, "");
  }
}

/**
 * Reconciles the lists a version 5 peer writes after the migration (see above), and keys the
 * components it adds. Clients never do this, so the server stays the only writer of the keyed
 * forms it creates and of the baselines. The server calls this once per loaded project document,
 * after migrating it.
 */
export function followLegacyComponentItems(doc: Y.Doc): void {
  const library = doc.getMap("library");
  library.observeDeep((events) => {
    const touched = new Set<Y.Map<unknown>>();
    const components: unknown = library.get("components");
    for (const event of events) {
      const target: unknown = event.target;
      if (target === library) {
        // The components map itself was replaced.
        if (event.changes.keys.has("components")) {
          for (const component of componentMaps(components)) touched.add(component);
        }
      } else if (target === components && components instanceof Y.Map) {
        for (const key of event.changes.keys.keys()) {
          const component: unknown = components.get(key);
          if (component instanceof Y.Map) touched.add(component);
        }
      } else if (target instanceof Y.Map && target.parent === components) {
        touched.add(target);
      }
    }
    const pending = [...touched].filter(needsKeying);
    if (pending.length === 0) return;
    doc.transact(() => {
      for (const component of pending) keyComponent(component, zTag(doc));
    }, "migration");
  });
}
