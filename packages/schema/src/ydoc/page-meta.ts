import * as Y from "yjs";
import { newId } from "../doc/ids";
import { ZKey } from "../doc/nodes";
import { keysBetween, zTag } from "../ops/z-order";
import type { Page } from "../doc/page";

/*
 * Page meta per field (schema version 7). A page map keeps its document title under `title` (a
 * plain value, absent when there is none) and its meta tags under `metaTags`: a Y.Map keyed by
 * tag id whose entries are Y.Maps with `name`, `content` and a fractional `order` key. Adding,
 * removing, editing or moving a tag touches only that tag's entry, and the title is independent
 * of the tags, so concurrent edits merge field by field.
 *
 * The version 6 layout, one plain `meta` value `{ title?, tags: [{ name, content }] }`, stays on
 * migrated pages: a peer still on version 6 may write it later (see `followLegacyPageMeta`). A
 * page holding a `metaTags` map reads only the new keys; one without it (not migrated yet) reads
 * the legacy value, so reads never need a write.
 */

export const PAGE_TITLE = "title";
export const PAGE_META_TAGS = "metaTags";
export const LEGACY_PAGE_META = "meta";

export type PageMeta = Page["meta"];
export type PageMetaTag = PageMeta["tags"][number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const orderKey = (value: unknown): string => (ZKey.safeParse(value).success ? String(value) : "");

/** Id of the tag at `index` of a legacy list: stable, so every reader and writer agree on it. */
export const legacyTagId = (index: number): string => `m${index}`;

/** A legacy `meta` value as read meta, tags carrying their `legacyTagId`. */
function legacyMeta(raw: unknown): PageMeta {
  const meta = isRecord(raw) ? raw : {};
  const tags = Array.isArray(meta.tags) ? (meta.tags as unknown[]) : [];
  const title = textOf(meta.title);
  return {
    ...(title !== "" ? { title } : {}),
    tags: tags.map((tag, index) => {
      const entry = isRecord(tag) ? tag : {};
      return { id: legacyTagId(index), name: textOf(entry.name), content: textOf(entry.content) };
    }),
  };
}

type OrderedTag = { id: string; name: string; content: string; order: string };

const byOrder = (a: OrderedTag, b: OrderedTag) =>
  a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * Read meta of a stored page (its JSON, as `fromY` gives it): the new keys when the page has
 * them, the legacy value otherwise. Other fields are kept; the stored keys are dropped.
 */
export function pageFromStored(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const { [PAGE_TITLE]: title, [PAGE_META_TAGS]: tags, [LEGACY_PAGE_META]: legacy, ...rest } = raw;
  if (!isRecord(tags)) return { ...rest, meta: legacyMeta(legacy) };
  const ordered = Object.entries(tags)
    .filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]))
    .map(([id, tag]) => ({
      id,
      name: textOf(tag.name),
      content: textOf(tag.content),
      order: orderKey(tag.order),
    }))
    .sort(byOrder);
  const kept = textOf(title);
  return {
    ...rest,
    meta: {
      ...(kept !== "" ? { title: kept } : {}),
      tags: ordered.map(({ id, name, content }) => ({ id, name, content })),
    },
  };
}

/** Order keys for `count` tags appended after `last` (written by the peer tagged `tag`). */
export const tagKeysAfter = (last: string, count: number, tag: string): string[] =>
  keysBetween(last, null, count, tag);

/**
 * The stored form of a page about to be written whole (`addPage`): `meta` becomes `title` and a
 * `metaTags` record in list order. Tags without an id get a new one.
 */
export function pageToStored(page: Page): Record<string, unknown> {
  const { meta, ...rest } = page;
  const keys = tagKeysAfter("", meta.tags.length, "");
  const tags: Record<string, unknown> = {};
  meta.tags.forEach((tag, index) => {
    const id = tag.id ?? newId();
    tags[tags[id] === undefined ? id : newId()] = {
      name: tag.name,
      content: tag.content,
      order: keys[index],
    };
  });
  return {
    ...rest,
    ...(meta.title !== undefined && meta.title !== "" ? { [PAGE_TITLE]: meta.title } : {}),
    [PAGE_META_TAGS]: tags,
  };
}

function tagMap(name: string, content: string, order: string): Y.Map<unknown> {
  return new Y.Map<unknown>([
    ["name", name],
    ["content", content],
    ["order", order],
  ]);
}

/** The tag maps of a page map in order, with their stored fields. */
export function orderedTags(tags: Y.Map<unknown>): (OrderedTag & { map: Y.Map<unknown> })[] {
  return [...tags.entries()]
    .filter((entry): entry is [string, Y.Map<unknown>] => entry[1] instanceof Y.Map)
    .map(([id, map]) => ({
      id,
      map,
      name: textOf(map.get("name")),
      content: textOf(map.get("content")),
      order: orderKey(map.get("order")),
    }))
    .sort(byOrder);
}

/**
 * Lays out the meta of a page map per field from its legacy value, when it has no `metaTags` map
 * yet. True when it wrote. Tags keep their `legacyTagId`, so reads before and after agree, and
 * two writers laying out the same page write the same content. The legacy value stays.
 */
export function layoutPageMeta(page: Y.Map<unknown>): boolean {
  if (page.get(PAGE_META_TAGS) instanceof Y.Map) return false;
  const meta = legacyMeta(page.get(LEGACY_PAGE_META));
  const keys = tagKeysAfter("", meta.tags.length, "");
  const tags = new Y.Map<unknown>();
  meta.tags.forEach((tag, index) => {
    tags.set(tag.id ?? legacyTagId(index), tagMap(tag.name, tag.content, keys[index] ?? "V"));
  });
  page.set(PAGE_META_TAGS, tags);
  if (meta.title !== undefined && page.get(PAGE_TITLE) !== meta.title) {
    page.set(PAGE_TITLE, meta.title);
  }
  return true;
}

/**
 * Applies the legacy `meta` value a version 6 peer wrote to a laid out page: the title, and the
 * tag list as that peer wants it. Tags still listed keep their entry (matched in order by name
 * and content), so a concurrent edit of another tag by a current peer survives; tags no longer
 * listed are removed and new ones added. Order keys are rewritten only when the order changed.
 */
export function applyLegacyPageMeta(page: Y.Map<unknown>, tag: string): void {
  if (layoutPageMeta(page)) return;
  const tags = page.get(PAGE_META_TAGS);
  if (!(tags instanceof Y.Map)) return;
  const meta = legacyMeta(page.get(LEGACY_PAGE_META));
  if (meta.title === undefined) {
    if (page.has(PAGE_TITLE)) page.delete(PAGE_TITLE);
  } else if (page.get(PAGE_TITLE) !== meta.title) {
    page.set(PAGE_TITLE, meta.title);
  }
  const current = orderedTags(tags);
  const unused = new Set(current);
  const wanted = meta.tags.map((wantedTag) => {
    const match = current.find(
      (entry) =>
        unused.has(entry) && entry.name === wantedTag.name && entry.content === wantedTag.content,
    );
    if (match) unused.delete(match);
    return { tag: wantedTag, match };
  });
  for (const entry of unused) tags.delete(entry.id);
  const kept = wanted.flatMap(({ match }) => (match ? [match] : []));
  const inOrder = kept.every((entry, index) => index === 0 || byOrder(kept[index - 1]!, entry) < 0);
  const last = current.at(-1)?.order ?? "";
  if (inOrder && wanted.every(({ match }, index) => match || index >= kept.length)) {
    // Only additions at the end: they go after every current tag.
    const added = wanted.filter(({ match }) => !match);
    const keys = tagKeysAfter(last, added.length, tag);
    added.forEach(({ tag: next }, index) => {
      tags.set(newId(), tagMap(next.name, next.content, keys[index] ?? "V"));
    });
    return;
  }
  const keys = tagKeysAfter(last, wanted.length, tag);
  wanted.forEach(({ tag: next, match }, index) => {
    const order = keys[index] ?? "V";
    if (match) match.map.set("order", order);
    else tags.set(newId(), tagMap(next.name, next.content, order));
  });
}

/**
 * Lays out the pages a version 6 peer adds after the migration, and applies the legacy `meta`
 * values it writes (an old tab, or edits it queued offline), like `followLegacyZOrder` does for
 * layer order. Current peers never write `meta`, so only such writes reach here. The server calls
 * this once per loaded project document, after migrating it.
 */
export function followLegacyPageMeta(doc: Y.Doc): void {
  const pages = doc.getMap("pages");
  pages.observeDeep((events) => {
    const added = new Set<Y.Map<unknown>>();
    const written = new Set<Y.Map<unknown>>();
    for (const event of events) {
      const target: unknown = event.target;
      if (target === pages) {
        for (const [key, change] of event.changes.keys) {
          const page: unknown = pages.get(key);
          if (change.action !== "delete" && page instanceof Y.Map) added.add(page);
        }
      } else if (target instanceof Y.Map && target.parent === pages) {
        if (event.changes.keys.has(LEGACY_PAGE_META)) written.add(target as Y.Map<unknown>);
      }
    }
    const pending = [
      ...[...added].filter((page) => !(page.get(PAGE_META_TAGS) instanceof Y.Map)),
      ...[...written].filter((page) => !added.has(page)),
    ];
    if (pending.length === 0) return;
    doc.transact(() => {
      for (const page of pending) {
        if (added.has(page)) layoutPageMeta(page);
        else applyLegacyPageMeta(page, zTag(doc));
      }
    }, "migration");
  });
}
