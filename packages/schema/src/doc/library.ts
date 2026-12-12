import { z } from "zod";
import { keysBetween } from "../ops/z-order";
import { AssetId, ComponentId, IconSetId, newId, SnapshotId } from "./ids";
import { ZKey } from "./nodes";

/** The `virta-` tag prefix is reserved for system components such as `<virta-icon>`. */
export const RESERVED_TAG_PREFIX = "virta";

/** Kebab-case custom element names: lowercase letters and digits in hyphen-separated words. */
export const COMPONENT_TAG_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;

/** Hyphenated names the HTML standard reserves; they can never be custom element names. */
export const RESERVED_ELEMENT_NAMES: ReadonlySet<string> = new Set([
  "annotation-xml",
  "color-profile",
  "font-face",
  "font-face-src",
  "font-face-uri",
  "font-face-format",
  "font-face-name",
  "missing-glyph",
]);

const customElementTag = z
  .string()
  .regex(COMPONENT_TAG_PATTERN, "must be a valid custom element name (lowercase, with a hyphen)")
  .refine((tag) => !RESERVED_ELEMENT_NAMES.has(tag), "is a name reserved by HTML");

/** A component tag: a custom element name outside the reserved `virta-` prefix. */
export const ComponentTag = customElementTag.refine(
  (tag) => !tag.startsWith(`${RESERVED_TAG_PREFIX}-`),
  "the virta- tag prefix is reserved for system components",
);

/** Prop and variant axis names: lowercase attribute names, so HTML parsing never changes them. */
export const COMPONENT_ATTRIBUTE_PATTERN = /^[a-z_][a-z0-9_.-]*$/;

/**
 * Attributes of the host that keep their HTML meaning (identity, styling, slotting, vid) or are
 * reserved for Virta, so they cannot be props or variant axes.
 */
export function isReservedAttributeName(name: string): boolean {
  return (
    /^on/.test(name) ||
    name === "class" ||
    name === "id" ||
    name === "is" ||
    name === "slot" ||
    name === "style" ||
    name === "data-vid" ||
    name.startsWith("data-virta-")
  );
}

/** A prop or variant axis name the engine accepts (see `COMPONENT_ATTRIBUTE_PATTERN`). */
export const ComponentAttributeName = z
  .string()
  .regex(COMPONENT_ATTRIBUTE_PATTERN, "must be a lowercase attribute name")
  .refine((name) => !isReservedAttributeName(name), "is a reserved attribute name");

/**
 * A slot name the ops accept: "" (the default slot) or a name under the attribute rules, so it is
 * written as a `slot="..."` value and matched by `<slot name="...">` without any escaping.
 */
export function isComponentSlotName(name: string): boolean {
  return name === "" || COMPONENT_ATTRIBUTE_PATTERN.test(name);
}

export const LibraryPrefix = z
  .string()
  .regex(/^[a-z][a-z0-9]*$/, "must be lowercase alphanumeric")
  .refine((prefix) => prefix !== RESERVED_TAG_PREFIX, "the virta prefix is reserved");
export const CopyPrefix = z
  .string()
  .max(32)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  .refine((prefix) => prefix !== "virta" && !prefix.startsWith("virta-"));
export const MAX_INITIAL_SOURCE = 100_000;
export type LibraryPrefix = z.infer<typeof LibraryPrefix>;

type ChangeKind = "added" | "changed" | "removed";
type ChangelogEntry = { change: ChangeKind } & (
  { kind: "component"; tag: string } | { kind: "token"; name: string }
);

export function defaultLibraryChangelog(
  changes: readonly ChangelogEntry[],
  label: (change: ChangeKind) => string = (change) => change,
): string {
  return changes
    .map(
      (entry) =>
        `${entry.kind === "component" ? entry.tag : entry.name}: ${label(entry.change).toLowerCase()}`,
    )
    .join("\n");
}

/**
 * Props, slots and variant axes are stored keyed by a stable item id (schema version 6), each
 * item a shared map with a fractional `order` key, so concurrent edits merge field by field and
 * concurrent additions never drop one another. Reading lists them in order with their `id`.
 */
const ItemId = z.string().min(1);

export const PropDef = z.object({
  id: ItemId.optional(),
  name: z.string().min(1),
  type: z.enum(["string", "number", "boolean", "enum", "asset", "token"]),
  default: z.unknown().optional(),
  options: z.array(z.string()).optional(),
});
export type PropDef = z.infer<typeof PropDef>;

export const VariantAxis = z.object({
  id: ItemId.optional(),
  name: z.string().min(1),
  values: z.array(z.string()).min(1),
});
export type VariantAxis = z.infer<typeof VariantAxis>;

export const ComponentSlot = z.object({
  id: ItemId.optional(),
  name: z.string(),
  default: z.string().optional(),
});
export type ComponentSlot = z.infer<typeof ComponentSlot>;

export const COMPONENT_ITEM_KINDS = ["props", "slots", "variants"] as const;
export type ComponentItemKind = (typeof COMPONENT_ITEM_KINDS)[number];

/*
 * Stored layout of a component (schema version 6). The lists of the typed `Component` live under
 * their own keys, keyed for merging:
 * - `propItems`, `slotItems`, `variantItems`: maps of item id to a shared map of the item's fields
 *   plus its fractional `order` key;
 * - `previewSnapshots`: map of snapshot id to its fractional order key (membership merges).
 * The version 5 lists (`props`, `slots`, `variants`, `previewSnapshotIds`) are never written by
 * this version: a late version 5 peer may still write them, and the server reconciles its change
 * into the keyed items (`followLegacyComponentItems`) against the baseline it keeps in
 * `legacySync`.
 */
export const COMPONENT_ITEM_KEYS = {
  props: "propItems",
  slots: "slotItems",
  variants: "variantItems",
} as const satisfies Record<ComponentItemKind, string>;
export const COMPONENT_PREVIEW_KEY = "previewSnapshots";
export const COMPONENT_LEGACY_PREVIEW_KEY = "previewSnapshotIds";
export const COMPONENT_LEGACY_SYNC_KEY = "legacySync";

const STORED_ONLY_KEYS: readonly string[] = [
  ...Object.values(COMPONENT_ITEM_KEYS),
  COMPONENT_PREVIEW_KEY,
  COMPONENT_LEGACY_SYNC_KEY,
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A fractional order key as stored; "" (first) when missing or written badly. */
export function orderKeyOf(order: unknown): string {
  return ZKey.safeParse(order).success ? (order as string) : "";
}

/** The fractional order key of a stored item; "" (first) when missing or written badly. */
export function itemOrderOf(item: unknown): string {
  return orderKeyOf(isPlainObject(item) ? item["order"] : undefined);
}

/** Entries sorted by order key, then id: the display order every peer computes the same way. */
export function byOrderThenId(
  a: { id: string; order: string },
  b: { id: string; order: string },
): number {
  return a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Items the engine accepts: props and variant axes are attributes of the instance host, so their
 * names follow `ComponentAttributeName` (a `class` prop would make the whole definition invalid).
 */
export const COMPONENT_ITEM_SCHEMAS = {
  props: PropDef.extend({ name: ComponentAttributeName }),
  slots: ComponentSlot,
  variants: VariantAxis.extend({ name: ComponentAttributeName }),
} as const;

/**
 * Items in display order, each validated: items peers wrote badly are skipped, and so is an item
 * whose name an earlier one already uses (two peers adding the same name at once). `names` is
 * shared by props and variant axes, which are both attributes of the host. Nothing is written:
 * the next edit of the component can fix it.
 */
function repairItems(
  entries: readonly { id: string | undefined; item: unknown }[],
  kind: ComponentItemKind,
  names: Set<string>,
): unknown[] {
  const items: unknown[] = [];
  for (const { id, item } of entries) {
    if (!isPlainObject(item)) continue;
    // Unknown fields, `order` among them, are dropped by the item schema.
    const parsed = COMPONENT_ITEM_SCHEMAS[kind].safeParse(
      id === undefined ? item : { ...item, id },
    );
    if (!parsed.success || names.has(parsed.data.name)) continue;
    names.add(parsed.data.name);
    items.push(parsed.data);
  }
  return items;
}

function keyedEntries(stored: Record<string, unknown>): { id: string; item: unknown }[] {
  return Object.entries(stored)
    .map(([id, item]) => ({ id, item, order: itemOrderOf(item) }))
    .sort(byOrderThenId);
}

/**
 * The typed JSON of a stored component: keyed items and preview snapshots become ordered lists
 * (repaired, see `repairItems`), stored-only keys are dropped. A component without keyed items
 * (written by a version 5 peer, not yet reconciled by the server) is read from its lists, repaired
 * the same way. Pure: reading never writes the document.
 */
export function decodeStoredComponent(value: unknown): unknown {
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = { ...value };
  for (const key of STORED_ONLY_KEYS) delete out[key];
  const attributes = new Set<string>();
  for (const kind of COMPONENT_ITEM_KINDS) {
    const keyed = value[COMPONENT_ITEM_KEYS[kind]];
    const legacy = value[kind];
    const entries = isPlainObject(keyed)
      ? keyedEntries(keyed)
      : Array.isArray(legacy)
        ? (legacy as unknown[]).map((item) => ({ id: undefined, item }))
        : null;
    if (entries === null) continue;
    out[kind] = repairItems(entries, kind, kind === "slots" ? new Set() : attributes);
  }
  const preview = value[COMPONENT_PREVIEW_KEY];
  const legacyPreview = value[COMPONENT_LEGACY_PREVIEW_KEY];
  const ids = isPlainObject(preview)
    ? Object.entries(preview)
        .map(([id, order]) => ({ id, order: orderKeyOf(order) }))
        .sort(byOrderThenId)
        .map(({ id }) => id)
    : Array.isArray(legacyPreview)
      ? (legacyPreview as unknown[])
      : null;
  if (ids !== null) {
    out[COMPONENT_LEGACY_PREVIEW_KEY] = [
      ...new Set(ids.filter((id) => SnapshotId.safeParse(id).success)),
    ];
  }
  return out;
}

/**
 * Increasing order keys for `ids` in that order. An id that has a key in `existing` keeps it when
 * it still sorts after its predecessor, so writing a list back unchanged (or with one entry moved
 * or added) writes no key, or only the keys of what moved: a concurrent move by a peer survives.
 */
export function stableOrderKeys(
  ids: readonly string[],
  existing: Readonly<Record<string, string>>,
  tag: string,
): string[] {
  if (Object.keys(existing).length === 0) return keysBetween("", null, ids.length, tag);
  const keys: string[] = [];
  let previous = "";
  ids.forEach((id, index) => {
    const own = existing[id];
    let key: string;
    if (own !== undefined && own !== "" && own > previous) {
      key = own;
    } else {
      const next = existing[ids[index + 1] ?? ""];
      const high = next !== undefined && next > previous ? next : null;
      key = keysBetween(previous, high, 1, tag)[0] ?? "V";
    }
    keys.push(key);
    previous = key;
  });
  return keys;
}

/** Order keys of a stored keyed map (items or preview snapshots), by id. */
function storedOrders(
  stored: unknown,
  orderOf: (entry: unknown) => string,
): Record<string, string> {
  if (!isPlainObject(stored)) return {};
  return Object.fromEntries(Object.entries(stored).map(([id, entry]) => [id, orderOf(entry)]));
}

/**
 * Items of a list keyed by id with increasing order keys; given ids are kept when unique, and so
 * are the order keys in `existing` where they still fit (see `stableOrderKeys`).
 */
export function keyedComponentItems(
  items: readonly unknown[],
  tag: string,
  existing: Readonly<Record<string, string>> = {},
): Record<string, Record<string, unknown>> {
  const entries: [string, Record<string, unknown>][] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    const given = item["id"];
    const id = typeof given === "string" && given !== "" && !seen.has(given) ? given : newId();
    seen.add(id);
    entries.push([id, Object.fromEntries(Object.entries(item).filter(([key]) => key !== "id"))]);
  }
  const keys = stableOrderKeys(
    entries.map(([id]) => id),
    existing,
    tag,
  );
  return Object.fromEntries(
    entries.map(([id, fields], index) => [id, { ...fields, order: keys[index] }]),
  );
}

/**
 * The stored layout of (part of) a typed component: each list present becomes its keyed form
 * under its stored key (see `COMPONENT_ITEM_KEYS`); other fields are kept. Order keys carry
 * `tag` (see `keysBetween`); given the component as stored (`stored`), entries keep the order keys
 * they have there where they still fit.
 */
export function encodeStoredComponent(
  value: Record<string, unknown>,
  tag = "",
  stored?: unknown,
): Record<string, unknown> {
  const current = isPlainObject(stored) ? stored : {};
  const out: Record<string, unknown> = { ...value };
  for (const kind of COMPONENT_ITEM_KINDS) {
    if (!(kind in value)) continue;
    delete out[kind];
    const list = value[kind];
    out[COMPONENT_ITEM_KEYS[kind]] = keyedComponentItems(
      Array.isArray(list) ? list : [],
      tag,
      storedOrders(current[COMPONENT_ITEM_KEYS[kind]], itemOrderOf),
    );
  }
  if (COMPONENT_LEGACY_PREVIEW_KEY in value) {
    delete out[COMPONENT_LEGACY_PREVIEW_KEY];
    const list = value[COMPONENT_LEGACY_PREVIEW_KEY];
    const ids = [...new Set(Array.isArray(list) ? (list as unknown[]) : [])].filter(
      (id): id is string => typeof id === "string",
    );
    const keys = stableOrderKeys(
      ids,
      storedOrders(current[COMPONENT_PREVIEW_KEY], orderKeyOf),
      tag,
    );
    out[COMPONENT_PREVIEW_KEY] = Object.fromEntries(ids.map((id, index) => [id, keys[index]]));
  }
  return out;
}

/**
 * Component metadata stored in the library content. Template, css and js live in the
 * component's own source document, whose id is derived from the component id
 * (`componentSourceDocId`): a `sourceDocId` field peers may still store is ignored.
 */
const ComponentFields = z.object({
  id: ComponentId,
  tag: ComponentTag,
  copiedPrefix: CopyPrefix.optional(),
  name: z.string(),
  description: z.string().optional(),
  category: z.string().optional(),
  props: z.array(PropDef),
  slots: z.array(ComponentSlot),
  variants: z.array(VariantAxis).optional(),
  encapsulation: z.enum(["light", "shadow"]),
  previewSnapshotIds: z.array(SnapshotId).optional(),
});
export const Component = z.preprocess(decodeStoredComponent, ComponentFields);
export type Component = z.infer<typeof Component>;

/** JSON content of a component source document. */
export const ComponentSource = z.object({
  template: z.string(),
  css: z.string(),
  js: z.string(),
});
export type ComponentSource = z.infer<typeof ComponentSource>;

export const FontFace = z.object({
  family: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[\p{L}\p{N} _.-]+$/u),
  weight: z.number().int().min(1).max(1000),
  style: z.enum(["normal", "italic", "oblique"]),
  order: ZKey,
});
export type FontFace = z.infer<typeof FontFace>;

export const IconSet = z.object({
  id: IconSetId,
  name: z.string(),
  icons: z.record(z.string(), AssetId),
});
export type IconSet = z.infer<typeof IconSet>;

export const LibraryContent = z
  .object({
    prefix: LibraryPrefix,
    components: z.record(ComponentId, Component),
    fonts: z.record(AssetId, FontFace).optional(),
    iconSets: z.record(IconSetId, IconSet),
    /**
     * The library page's order set by hand (07 · Library page): component id to a fractional
     * order key, read with `orderKeyOf` (a bad key reads as none). Components without one follow
     * in the generated order.
     */
    pageOrder: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((library, ctx) => {
    for (const [id, component] of Object.entries(library.components)) {
      if (!component.tag.startsWith(`${component.copiedPrefix ?? library.prefix}-`)) {
        ctx.addIssue({
          code: "custom",
          path: ["components", id, "tag"],
          message: `tag must start with the library prefix "${library.prefix}-"`,
        });
      }
    }
  });
export type LibraryContent = z.infer<typeof LibraryContent>;
