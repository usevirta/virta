import { parseFragment } from "parse5";
import * as Y from "yjs";
import { componentSourceDocId } from "../doc/component-source";
import { ComponentId, DocId, newId, SnapshotId } from "../doc/ids";
import {
  byOrderThenId,
  Component,
  COMPONENT_ITEM_KEYS,
  COMPONENT_ITEM_KINDS,
  COMPONENT_ITEM_SCHEMAS,
  COMPONENT_PREVIEW_KEY,
  COMPONENT_TAG_PATTERN,
  isComponentSlotName,
  itemOrderOf,
  orderKeyOf,
  RESERVED_ELEMENT_NAMES,
  RESERVED_TAG_PREFIX,
  type ComponentItemKind,
  type ComponentSlot,
  type PropDef,
  type VariantAxis,
} from "../doc/library";
import { keysBetween, zTag } from "../ops/z-order";
import { toY, transact, yShape, type DocOrigin } from "./accessors";
import type { ProjectDocAccessor } from "./project-doc";
import type { DefaultTreeAdapterTypes } from "parse5";

/*
 * Component masters in the project library (07 · Component). The metadata lives in the project
 * document; template, css and js live in the component's source subdocument, created by the API
 * and writable only by the holder of the component lock (10 · Multiplayer). Its id is derived from
 * the project document id and the component id (`componentSourceDocId`), never read from the
 * document, so no peer can bind a master to another source.
 *
 * Every field of a component is merged on its own (last writer wins per field). Props, slots and
 * variant axes are keyed by item id with a fractional `order` key, and preview snapshots are a
 * membership map ordered the same way (schema version 6): an edit writes only the fields that
 * change, a move writes only `order`, and two peers adding entries at once both keep theirs. What
 * concurrent edits can still break (two components with one tag, two items with one name) is
 * repaired when reading (see `Component` and `renderableComponents`), never by rewriting the
 * document.
 *
 * Tags must be unique across the libraries the project sees: the project library is read here,
 * the tags of linked libraries (M5-12) are passed in by the caller as `otherTags`.
 */

export type ComponentTagError = "invalid" | "reserved" | "prefix" | "taken";

export type ComponentError =
  | ComponentTagError
  | "not_found"
  /** Content the schema refuses (empty name, unknown prop type, bad attribute name...). */
  | "invalid_content"
  /** A prop or variant axis (they share the host's attributes), or a slot, uses the name already. */
  | "name_taken"
  /** A component with this id exists already. */
  | "exists";

export type ComponentResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; error: ComponentError }
  /** Pages or other components still use the tag; nothing changed. Retry with `confirmed`. */
  | { ok: false; error: "in_use"; instances: number };

type Failure = Extract<ComponentResult, { ok: false }>;
const fail = (error: ComponentError): Failure => ({ ok: false, error });
const OK = { ok: true } as const;

/** Tags of the linked libraries the project also sees (07 · Global library); none before M5-12. */
export type TagScope = { otherTags?: Iterable<string> };

/**
 * Reads the html of a page source or the template of a component source, whether or not it is
 * loaded (the web client opens the subdocument, the API reads the persisted state). Null when it
 * cannot be read or is not a source of this project: the count is then incomplete and the caller
 * must not go on.
 */
export type SourceReader = (source: {
  kind: "page" | "component";
  docId: string;
}) => Promise<string | null>;

/**
 * Thrown when a source of the project cannot be established or read (a page without a valid
 * source id, a source the reader refuses), so an instance count would be incomplete.
 */
export class IncompleteInstanceCountError extends Error {
  constructor(readonly source: string) {
    super(`Source ${source} could not be read; the instance count would be incomplete`);
    this.name = "IncompleteInstanceCountError";
  }
}

/** How to find every instance of a component, and whether to go on when there are some. */
export type InstanceCheck = {
  /** `docs.id` of the project root document (component sources derive from it). */
  projectDocId: string;
  readSource: SourceReader;
  confirmed?: boolean;
};

/**
 * Checks a tag for a component of the library with `prefix`: a kebab-case custom element name,
 * outside the reserved `virta-` prefix, starting with the library prefix, and used by no other
 * component in `taken`.
 */
export function validateComponentTag(
  tag: string,
  prefix: string,
  taken: Iterable<string>,
): ComponentTagError | null {
  if (!COMPONENT_TAG_PATTERN.test(tag) || RESERVED_ELEMENT_NAMES.has(tag)) return "invalid";
  if (tag.startsWith(`${RESERVED_TAG_PREFIX}-`)) return "reserved";
  if (prefix === "" || !tag.startsWith(`${prefix}-`)) return "prefix";
  for (const other of taken) if (other === tag) return "taken";
  return null;
}

function componentsMap(project: ProjectDocAccessor): Y.Map<unknown> | undefined {
  return project.library.record("components")?.y;
}

function componentMap(project: ProjectDocAccessor, id: string): Y.Map<unknown> | undefined {
  const entry = componentsMap(project)?.get(id);
  return entry instanceof Y.Map ? entry : undefined;
}

/** The stored `tag` of a component entry, whether a shared map or a plain object. */
function storedTag(entry: unknown): unknown {
  if (entry instanceof Y.Map) return entry.get("tag");
  return typeof entry === "object" && entry !== null && !Array.isArray(entry)
    ? (entry as Record<string, unknown>)["tag"]
    : undefined;
}

/**
 * Tags stored in the project library, valid or not and however the entry is stored (the reader
 * decodes plain object entries as well as shared maps), except the one of component `except`.
 */
function projectTags(project: ProjectDocAccessor, except?: string): string[] {
  const tags: string[] = [];
  for (const [id, entry] of componentsMap(project)?.entries() ?? []) {
    const tag = storedTag(entry);
    if (id !== except && typeof tag === "string") tags.push(tag);
  }
  return tags;
}

function checkTag(
  project: ProjectDocAccessor,
  tag: string,
  scope: TagScope,
  except?: ComponentId,
): ComponentTagError | null {
  const prefix =
    (except && readComponent(project, except)?.copiedPrefix) ?? project.library.get("prefix");
  const taken = [...projectTags(project, except), ...(scope.otherTags ?? [])];
  return validateComponentTag(tag, typeof prefix === "string" ? prefix : "", taken);
}

/** A component as peers wrote it, validated and repaired; null when missing or invalid. */
export function readComponent(project: ProjectDocAccessor, id: ComponentId): Component | null {
  const parsed = Component.safeParse(project.library.record("components")?.get(id));
  return parsed.success ? parsed.data : null;
}

/**
 * The valid components of the project library, by id, for editors. When peers created two
 * components with one tag at once, both are listed so either can be renamed or deleted.
 */
export function readComponents(project: ProjectDocAccessor): Component[] {
  const components = project.library.record("components");
  const list: Component[] = [];
  for (const id of components?.ids() ?? []) {
    const parsed = Component.safeParse(components?.get(id));
    if (parsed.success) list.push(parsed.data);
  }
  return list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The components instances render with: the valid ones whose tag no other entry uses (counting
 * every entry, see `projectTags`). A tag two components share renders neither until one is
 * renamed or deleted, so nobody can take over the instances of a master by adding a component
 * with its tag (ids are chosen by clients).
 */
export function renderableComponents(project: ProjectDocAccessor): Component[] {
  const all = readComponents(project);
  const counts = new Map<string, number>();
  for (const tag of projectTags(project)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return all.filter((component) => counts.get(component.tag) === 1);
}

type Item = PropDef | ComponentSlot | VariantAxis;
type ItemOf<K extends ComponentItemKind> = K extends "props"
  ? PropDef
  : K extends "slots"
    ? ComponentSlot
    : VariantAxis;

/** Names an item of `kind` may not take: slots among slots, props and axes among both. */
function namesTaken(component: Component, kind: ComponentItemKind, except?: string): Set<string> {
  const kinds: readonly ComponentItemKind[] = kind === "slots" ? ["slots"] : ["props", "variants"];
  const names = new Set<string>();
  for (const other of kinds) {
    for (const item of component[other] ?? []) if (item.id !== except) names.add(item.name);
  }
  return names;
}

/**
 * Validates the lists of a new component before reading it: reading repairs (drops) invalid or
 * duplicate items, so they must be refused here rather than silently lost.
 */
function checkItems(input: NewComponent): ComponentError | null {
  const attributes = new Set<string>();
  for (const kind of COMPONENT_ITEM_KINDS) {
    const names = kind === "slots" ? new Set<string>() : attributes;
    for (const item of input[kind] ?? []) {
      const parsed = COMPONENT_ITEM_SCHEMAS[kind].safeParse(item);
      if (!parsed.success) return "invalid_content";
      if (kind === "slots" && !isComponentSlotName(parsed.data.name)) return "invalid_content";
      if (names.has(parsed.data.name)) return "name_taken";
      names.add(parsed.data.name);
    }
  }
  return null;
}

/**
 * Writes a validated component in the stored layout (keyed items). It replaces any entry with the
 * same id, so it is only for components that do not exist yet; edits go through the ops below.
 */
export function writeComponent(
  project: ProjectDocAccessor,
  component: Component,
  origin: DocOrigin,
): void {
  const components = project.library.record("components");
  if (!components) throw new Error("Project library is not initialized");
  // Every keyed form is created with the component, so peers never create competing ones.
  const complete = {
    ...component,
    variants: component.variants ?? [],
    previewSnapshotIds: component.previewSnapshotIds ?? [],
  };
  components.set(component.id, complete, origin);
}

export type NewComponent = {
  /**
   * Chosen by the client (`newId`) before it asks the API to create the source subdocument
   * (POST /projects/:id/components), whose id derives from it (`componentSourceDocId`).
   */
  id: ComponentId;
  tag: string;
  name: string;
  description?: string;
  category?: string;
  props?: PropDef[];
  slots?: ComponentSlot[];
  variants?: VariantAxis[];
  encapsulation?: "light" | "shadow";
  previewSnapshotIds?: SnapshotId[];
};

/**
 * Creates a component in the project library. A component deleted earlier can be created again
 * with its id: it gets the same source subdocument back.
 */
export function createComponent(
  project: ProjectDocAccessor,
  input: NewComponent,
  scope: TagScope,
  origin: DocOrigin,
): ComponentResult<{ component: Component }> {
  if (!ComponentId.safeParse(input.id).success) return fail("invalid_content");
  if (componentsMap(project)?.has(input.id)) return fail("exists");
  const tagError = checkTag(project, input.tag, scope);
  if (tagError) return fail(tagError);
  if (input.name.trim() === "") return fail("invalid_content");
  const itemsError = checkItems(input);
  if (itemsError) return fail(itemsError);
  const parsed = Component.safeParse({
    ...input,
    props: input.props ?? [],
    slots: input.slots ?? [],
    variants: input.variants ?? [],
    encapsulation: input.encapsulation ?? "light",
  });
  if (!parsed.success) return fail("invalid_content");
  writeComponent(project, parsed.data, origin);
  const component = readComponent(project, parsed.data.id);
  return component ? { ok: true, component } : fail("invalid_content");
}

type ParentNode = DefaultTreeAdapterTypes.ParentNode;

function countIn(node: ParentNode, tag: string): number {
  let count = 0;
  for (const child of node.childNodes) {
    if (!("tagName" in child)) continue;
    if (child.tagName === tag) count++;
    count += countIn(child, tag);
    if (child.tagName === "template" && "content" in child) count += countIn(child.content, tag);
  }
  return count;
}

/** Elements with `tag` in HTML sources. */
export function countComponentInstances(tag: string, sources: Iterable<string>): number {
  let count = 0;
  for (const source of sources) count += countIn(parseFragment(source), tag);
  return count;
}

/** Sources read at once while counting (each may flush and load a document on the server). */
export const INSTANCE_COUNT_CONCURRENCY = 8;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Slot defaults of a component entry as the reader repairs them, valid component or not. */
function slotDefaults(entry: unknown): string[] {
  const slots = isObject(entry) ? entry["slots"] : undefined;
  if (!Array.isArray(slots)) return [];
  return slots.flatMap((slot: unknown) => {
    const value = isObject(slot) ? slot["default"] : undefined;
    return typeof value === "string" ? [value] : [];
  });
}

/** Maps `items` through `fn`, at most `limit` at once, keeping their order. */
async function mapLimited<I, O>(
  items: readonly I[],
  limit: number,
  fn: (item: I) => Promise<O>,
): Promise<O[]> {
  const out: O[] = new Array<O>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index] as I);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Every instance of the component `id` in the project held by document `projectDocId`: in the
 * html of every page and in the template and slot defaults of every other component entry (valid
 * or not: an entry the editor cannot read may still be rendered by a peer), each source read
 * through `readSource` whether it is open or not, each document once and a few at a time. Throws
 * `IncompleteInstanceCountError` when a source cannot be established (a page without a valid
 * source id) or read.
 */
export async function countProjectInstances(
  project: ProjectDocAccessor,
  projectDocId: string,
  id: ComponentId,
  readSource: SourceReader,
): Promise<number> {
  const target = readComponent(project, id);
  const tag = target?.tag ?? storedTag(componentsMap(project)?.get(id));
  if (typeof tag !== "string") return 0;
  const sources = new Map<string, { kind: "page" | "component"; docId: string }>();
  for (const pageId of project.pages.ids()) {
    const docId = DocId.safeParse(project.pages.get(pageId)?.sourceDocId);
    if (!docId.success) throw new IncompleteInstanceCountError(`page ${pageId}`);
    sources.set(docId.data, { kind: "page", docId: docId.data });
  }
  const components = project.library.record("components");
  const defaults: string[] = [];
  for (const other of components?.ids() ?? []) {
    const entry: unknown = components?.get(other);
    // Entries that are not components at all (another kind of value) render nothing.
    if (other === id || !ComponentId.safeParse(other).success || !isObject(entry)) continue;
    const docId = componentSourceDocId(projectDocId, other);
    sources.set(docId, { kind: "component", docId });
    defaults.push(...slotDefaults(entry));
  }
  const texts = await mapLimited(
    [...sources.values()],
    INSTANCE_COUNT_CONCURRENCY,
    async (source) => {
      const text = await readSource(source);
      if (text === null) throw new IncompleteInstanceCountError(source.docId);
      return text;
    },
  );
  return countComponentInstances(tag, [...texts, ...defaults]);
}

/** A component of the project as the batch instance count sees it (`projectInstanceSources`). */
export type InstanceCountTarget = {
  id: ComponentId;
  /** The stored tag; null when the entry has none (nothing can be an instance of it). */
  tag: string | null;
  /** Its own source: instances inside it do not count for it. */
  docId: string;
  /** Its slot defaults, which do not count for it either. */
  defaults: string[];
};

/**
 * What a count of every component's instances reads (the same sources as
 * `countProjectInstances`): every page source and every component source of the project held by
 * `projectDocId`, plus the components with their own source and slot defaults. Throws
 * `IncompleteInstanceCountError` for a page without a valid source id.
 */
export function projectInstanceSources(
  project: ProjectDocAccessor,
  projectDocId: string,
): {
  sources: { kind: "page" | "component"; docId: string }[];
  components: InstanceCountTarget[];
} {
  const sources = new Map<string, { kind: "page" | "component"; docId: string }>();
  for (const pageId of project.pages.ids()) {
    const docId = DocId.safeParse(project.pages.get(pageId)?.sourceDocId);
    if (!docId.success) throw new IncompleteInstanceCountError(`page ${pageId}`);
    sources.set(docId.data, { kind: "page", docId: docId.data });
  }
  const record = project.library.record("components");
  const components: InstanceCountTarget[] = [];
  for (const other of record?.ids() ?? []) {
    const entry: unknown = record?.get(other);
    const id = ComponentId.safeParse(other);
    if (!id.success || !isObject(entry)) continue;
    const docId = componentSourceDocId(projectDocId, id.data);
    sources.set(docId, { kind: "component", docId });
    const tag =
      readComponent(project, id.data)?.tag ?? storedTag(componentsMap(project)?.get(other));
    components.push({
      id: id.data,
      tag: typeof tag === "string" ? tag : null,
      docId,
      defaults: slotDefaults(entry),
    });
  }
  return { sources: [...sources.values()], components };
}

/**
 * Reads `sources` through `readSource`, a few at a time (`INSTANCE_COUNT_CONCURRENCY`), into a
 * map of document id to text; throws `IncompleteInstanceCountError` when one cannot be read.
 */
export async function readInstanceSources(
  sources: readonly { kind: "page" | "component"; docId: string }[],
  readSource: SourceReader,
): Promise<Map<string, string>> {
  const texts = await mapLimited(sources, INSTANCE_COUNT_CONCURRENCY, async (source) => {
    const text = await readSource(source);
    if (text === null) throw new IncompleteInstanceCountError(source.docId);
    return text;
  });
  return new Map(sources.map((source, index) => [source.docId, texts[index] ?? ""]));
}

function countTagsIn(node: ParentNode, into: Map<string, number>): void {
  for (const child of node.childNodes) {
    if (!("tagName" in child)) continue;
    into.set(child.tagName, (into.get(child.tagName) ?? 0) + 1);
    countTagsIn(child, into);
    if (child.tagName === "template" && "content" in child) countTagsIn(child.content, into);
  }
}

/** Elements by tag in HTML sources. */
function tagCounts(sources: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const source of sources) countTagsIn(parseFragment(source), counts);
  return counts;
}

/**
 * Instances of every component in one pass over the texts read (`readInstanceSources`): each
 * source is parsed once, and a component's count is every element with its tag outside its own
 * source and slot defaults, as `countProjectInstances` counts it for one component.
 */
export function countAllInstances(
  components: readonly InstanceCountTarget[],
  texts: ReadonlyMap<string, string>,
): Record<string, number> {
  const perSource = new Map<string, Map<string, number>>();
  const total = new Map<string, number>();
  const add = (counts: Map<string, number>) => {
    for (const [tag, count] of counts) total.set(tag, (total.get(tag) ?? 0) + count);
  };
  for (const [docId, text] of texts) {
    const counts = tagCounts([text]);
    perSource.set(docId, counts);
    add(counts);
  }
  const ownDefaults = components.map((component) => tagCounts(component.defaults));
  for (const counts of ownDefaults) add(counts);
  const result: Record<string, number> = {};
  components.forEach((component, index) => {
    const { tag } = component;
    if (tag === null) {
      result[component.id] = 0;
      return;
    }
    const own =
      (perSource.get(component.docId)?.get(tag) ?? 0) + (ownDefaults[index]?.get(tag) ?? 0);
    result[component.id] = (total.get(tag) ?? 0) - own;
  });
  return result;
}

/** Every component's instances in the project, in one pass (see `countAllInstances`). */
export async function countAllProjectInstances(
  project: ProjectDocAccessor,
  projectDocId: string,
  readSource: SourceReader,
): Promise<Record<string, number>> {
  const { sources, components } = projectInstanceSources(project, projectDocId);
  return countAllInstances(components, await readInstanceSources(sources, readSource));
}

/** In use: the result to return, or null to go on. */
async function instancesCheck(
  project: ProjectDocAccessor,
  id: ComponentId,
  check: InstanceCheck,
): Promise<Failure | null> {
  if (check.confirmed === true) return null;
  const instances = await countProjectInstances(project, check.projectDocId, id, check.readSource);
  return instances > 0 ? { ok: false, error: "in_use", instances } : null;
}

/**
 * Changes a component's tag. Instances keep the old tag and stop rendering, so a tag still in use
 * (counted across every page and component, see `countProjectInstances`) needs `confirmed`. The
 * tag and the component are checked again once the count is done, right before writing: a peer
 * may have taken the tag, or deleted the component, meanwhile.
 */
export async function renameComponent(
  project: ProjectDocAccessor,
  id: ComponentId,
  tag: string,
  check: InstanceCheck & TagScope,
  origin: DocOrigin,
): Promise<ComponentResult> {
  const map = componentMap(project, id);
  if (!map) return fail("not_found");
  if (map.get("tag") === tag) return OK;
  const tagError = checkTag(project, tag, check, id);
  if (tagError) return fail(tagError);
  const inUse = await instancesCheck(project, id, check);
  if (inUse) return inUse;
  // The same shared map: a component deleted and created again meanwhile is another one.
  if (componentMap(project, id) !== map) return fail("not_found");
  if (map.get("tag") === tag) return OK;
  const tagTaken = checkTag(project, tag, check, id);
  if (tagTaken) return fail(tagTaken);
  transact(project.doc, origin, () => {
    map.set("tag", tag);
  });
  return OK;
}

/**
 * Removes a component from the library. Its source subdocument stays (a restored version can
 * still reach it). Instances stop rendering, so a component still in use (counted across every
 * page and component, see `countProjectInstances`) needs `confirmed`.
 */
export async function deleteComponent(
  project: ProjectDocAccessor,
  id: ComponentId,
  check: InstanceCheck,
  origin: DocOrigin,
): Promise<ComponentResult> {
  if (!componentsMap(project)?.has(id)) return fail("not_found");
  const inUse = await instancesCheck(project, id, check);
  if (inUse) return inUse;
  return deleteCountedComponent(project, id, origin);
}

/** Synchronous commit after an authoritative instance check, inside a live document transaction. */
export function deleteCountedComponent(
  project: ProjectDocAccessor,
  id: ComponentId,
  origin: DocOrigin,
): ComponentResult {
  const components = componentsMap(project);
  if (!components?.has(id)) return fail("not_found");
  transact(project.doc, origin, () => {
    components.delete(id);
  });
  return OK;
}

export type ComponentMetaPatch = {
  name?: string;
  /** null removes it. */
  description?: string | null;
  /** null removes it. */
  category?: string | null;
};

/** Updates name, description and category; only the fields that change are written. */
export function updateComponentMeta(
  project: ProjectDocAccessor,
  id: ComponentId,
  patch: ComponentMetaPatch,
  origin: DocOrigin,
): ComponentResult {
  const map = componentMap(project, id);
  if (!map) return fail("not_found");
  if (patch.name !== undefined && patch.name.trim() === "") return fail("invalid_content");
  transact(project.doc, origin, () => {
    for (const key of ["name", "description", "category"] as const) {
      const value = patch[key];
      if (value === undefined) continue;
      if (value === null) {
        if (map.has(key)) map.delete(key);
      } else if (map.get(key) !== value) {
        map.set(key, value);
      }
    }
  });
  return OK;
}

export function setComponentEncapsulation(
  project: ProjectDocAccessor,
  id: ComponentId,
  encapsulation: "light" | "shadow",
  origin: DocOrigin,
): ComponentResult {
  const map = componentMap(project, id);
  if (!map) return fail("not_found");
  if (map.get("encapsulation") !== encapsulation) {
    transact(project.doc, origin, () => {
      map.set("encapsulation", encapsulation);
    });
  }
  return OK;
}

/** A keyed map of a component (items or preview snapshots); undefined until the server keyed it. */
function keyedMap(
  project: ProjectDocAccessor,
  id: ComponentId,
  key: string,
): Y.Map<unknown> | undefined {
  const map = componentMap(project, id)?.get(key);
  return map instanceof Y.Map ? map : undefined;
}

/** Entry ids in display order, including entries the reader skips (their keys still bound gaps). */
function entriesInOrder(
  map: Y.Map<unknown>,
  orderOf: (entry: unknown) => string,
): { id: string; order: string }[] {
  return [...map.entries()]
    .map(([id, entry]) => ({ id, order: orderOf(entry) }))
    .sort(byOrderThenId);
}

const itemOrder = (entry: unknown) => itemOrderOf(entry instanceof Y.Map ? entry.toJSON() : entry);

/** A key placing an entry right before `before` (null: last), between its current neighbours. */
function orderKeyBefore(
  doc: Y.Doc,
  map: Y.Map<unknown>,
  orderOf: (entry: unknown) => string,
  moving: string | null,
  before: string | null,
): string | null {
  const order = entriesInOrder(map, orderOf).filter((entry) => entry.id !== moving);
  const at = before === null ? order.length : order.findIndex((entry) => entry.id === before);
  if (at === -1) return null;
  const low = order[at - 1]?.order ?? "";
  let high: string | null = order[at]?.order ?? null;
  // Equal keys (written badly) leave no gap: place it after the lower one instead.
  if (high !== null && high <= low) high = null;
  return keysBetween(low, high, 1, zTag(doc))[0] ?? null;
}

/** The item validated (unknown fields dropped), its name checked against the component as read now. */
function checkItem(
  component: Component,
  kind: ComponentItemKind,
  value: Record<string, unknown>,
  itemId: string,
): Item | ComponentError {
  const parsed = COMPONENT_ITEM_SCHEMAS[kind].safeParse({ ...value, id: itemId });
  if (!parsed.success) return "invalid_content";
  // Slot names are written into markup by the ops' callers: held to the attribute name rules
  // when set or changed. A stored name from before the rule keeps the slot editable as it is.
  const previous = component.slots.find((slot) => slot.id === itemId)?.name;
  if (kind === "slots" && parsed.data.name !== previous && !isComponentSlotName(parsed.data.name)) {
    return "invalid_content";
  }
  return namesTaken(component, kind, itemId).has(parsed.data.name) ? "name_taken" : parsed.data;
}

/** Item fields as stored: everything but the id, which is the key. */
function storedFields(item: Item): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([key]) => key !== "id"));
}

/**
 * Adds a prop, slot or variant axis right before item `before` (or last when omitted) and returns
 * its id.
 */
export function addComponentItem<K extends ComponentItemKind>(
  project: ProjectDocAccessor,
  id: ComponentId,
  kind: K,
  item: Omit<ItemOf<K>, "id">,
  origin: DocOrigin,
  before: string | null = null,
): ComponentResult<{ itemId: string }> {
  const component = readComponent(project, id);
  const items = keyedMap(project, id, COMPONENT_ITEM_KEYS[kind]);
  if (!component || !items) return fail("not_found");
  const itemId = newId();
  const checked = checkItem(component, kind, { ...item }, itemId);
  if (typeof checked === "string") return fail(checked);
  const order = orderKeyBefore(project.doc, items, itemOrder, null, before);
  if (order === null) return fail("not_found");
  transact(project.doc, origin, () => {
    items.set(itemId, toY({ ...storedFields(checked), order }, yShape.object({})));
  });
  return { ok: true, itemId };
}

/**
 * Updates fields of an item; only the fields that change are written, so peers editing other
 * fields of the same item keep their edits. A key set to `undefined` removes that field.
 */
export function updateComponentItem<K extends ComponentItemKind>(
  project: ProjectDocAccessor,
  id: ComponentId,
  kind: K,
  itemId: string,
  patch: Partial<Omit<ItemOf<K>, "id">>,
  origin: DocOrigin,
): ComponentResult {
  const component = readComponent(project, id);
  const stored = keyedMap(project, id, COMPONENT_ITEM_KEYS[kind])?.get(itemId);
  const current = component?.[kind]?.find((item) => item.id === itemId);
  if (!component || !(stored instanceof Y.Map) || !current) return fail("not_found");
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  const checked = checkItem(component, kind, next, itemId);
  if (typeof checked === "string") return fail(checked);
  transact(project.doc, origin, () => {
    const fields: Record<string, unknown> = checked;
    for (const key of Object.keys(patch)) {
      if (key === "id" || key === "order") continue;
      const value = fields[key];
      if (value === undefined) {
        if (stored.has(key)) stored.delete(key);
      } else if (JSON.stringify(stored.get(key)) !== JSON.stringify(value)) {
        stored.set(key, toY(value, yShape.value));
      }
    }
  });
  return OK;
}

export function removeComponentItem(
  project: ProjectDocAccessor,
  id: ComponentId,
  kind: ComponentItemKind,
  itemId: string,
  origin: DocOrigin,
): ComponentResult {
  const items = keyedMap(project, id, COMPONENT_ITEM_KEYS[kind]);
  if (!items?.has(itemId)) return fail("not_found");
  transact(project.doc, origin, () => {
    items.delete(itemId);
  });
  return OK;
}

/** Moves an item right before item `before` (null: last); only its `order` is written. */
export function moveComponentItem(
  project: ProjectDocAccessor,
  id: ComponentId,
  kind: ComponentItemKind,
  itemId: string,
  before: string | null,
  origin: DocOrigin,
): ComponentResult {
  const items = keyedMap(project, id, COMPONENT_ITEM_KEYS[kind]);
  const stored = items?.get(itemId);
  if (!items || !(stored instanceof Y.Map)) return fail("not_found");
  if (before === itemId) return OK;
  const order = orderKeyBefore(project.doc, items, itemOrder, itemId, before);
  if (order === null) return fail("not_found");
  transact(project.doc, origin, () => {
    stored.set("order", order);
  });
  return OK;
}

/**
 * Adds a snapshot to those shown for the component on the library page, right before `before`
 * (null: last). A snapshot already shown stays where it is.
 */
export function addComponentPreviewSnapshot(
  project: ProjectDocAccessor,
  id: ComponentId,
  snapshotId: SnapshotId,
  origin: DocOrigin,
  before: SnapshotId | null = null,
): ComponentResult {
  const preview = keyedMap(project, id, COMPONENT_PREVIEW_KEY);
  if (!preview) return fail("not_found");
  if (!SnapshotId.safeParse(snapshotId).success) return fail("invalid_content");
  if (preview.has(snapshotId)) return OK;
  const order = orderKeyBefore(project.doc, preview, orderKeyOf, null, before);
  if (order === null) return fail("not_found");
  transact(project.doc, origin, () => {
    preview.set(snapshotId, order);
  });
  return OK;
}

export function removeComponentPreviewSnapshot(
  project: ProjectDocAccessor,
  id: ComponentId,
  snapshotId: SnapshotId,
  origin: DocOrigin,
): ComponentResult {
  const preview = keyedMap(project, id, COMPONENT_PREVIEW_KEY);
  if (!preview?.has(snapshotId)) return fail("not_found");
  transact(project.doc, origin, () => {
    preview.delete(snapshotId);
  });
  return OK;
}

/** Moves a preview snapshot right before `before` (null: last); only its order key is written. */
export function moveComponentPreviewSnapshot(
  project: ProjectDocAccessor,
  id: ComponentId,
  snapshotId: SnapshotId,
  before: SnapshotId | null,
  origin: DocOrigin,
): ComponentResult {
  const preview = keyedMap(project, id, COMPONENT_PREVIEW_KEY);
  if (!preview?.has(snapshotId)) return fail("not_found");
  if (before === snapshotId) return OK;
  const order = orderKeyBefore(project.doc, preview, orderKeyOf, snapshotId, before);
  if (order === null) return fail("not_found");
  transact(project.doc, origin, () => {
    preview.set(snapshotId, order);
  });
  return OK;
}
