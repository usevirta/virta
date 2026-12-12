import * as Y from "yjs";

/**
 * Origin attached to every local transaction, so undo managers, persistence
 * and attribution can tell who or what changed the document.
 */
export const DOC_ORIGINS = [
  "user",
  "agent",
  "normalizer",
  "restore",
  "migration",
  "system",
] as const;
export type DocOrigin = (typeof DOC_ORIGINS)[number];

export function isDocOrigin(value: unknown): value is DocOrigin {
  return typeof value === "string" && (DOC_ORIGINS as readonly string[]).includes(value);
}

/** The origin of a transaction, or undefined when it was not produced by these helpers (e.g. a remote update). */
export function transactionOrigin(transaction: Y.Transaction): DocOrigin | undefined {
  const origin: unknown = transaction.origin;
  return isDocOrigin(origin) ? origin : undefined;
}

/**
 * Runs `fn` inside one transaction of the document that owns `type`. Nested
 * calls join the outer transaction and keep its origin.
 */
export function transact(
  type: Y.Doc | { readonly doc: Y.Doc | null },
  origin: DocOrigin,
  fn: () => void,
) {
  const doc = type instanceof Y.Doc ? type : type.doc;
  if (!doc) throw new Error("Shared type is not attached to a Y.Doc");
  doc.transact(fn, origin);
}

/*
 * Shapes describe how a JSON value is laid out in Yjs:
 * - value:  stored as a plain value, replaced atomically (last writer wins)
 * - text:   Y.Text, merged character by character
 * - list:   Y.Array of plain values
 * - objects: Y.Array of Y.Maps laid out by `of`, so each item keeps a stable
 *           identity and its fields merge independently
 * - record: Y.Map keyed by id, each entry laid out by `of`
 * - object: Y.Map with one key per field, so fields merge independently;
 *           fields not listed in `fields` are plain values. An object whose stored layout
 *           differs from its JSON type has a `codec`: `encode` maps (part of) the JSON value to
 *           the stored fields before writing (given the object as stored, when it exists),
 *           `decode` maps the stored JSON back when reading. Writing a field of such an object
 *           merges its record fields into the stored maps (see `ObjectAccessor.update`).
 */
export interface YValueShape {
  readonly kind: "value";
  readonly sharedObjects?: boolean;
}
export interface YTextShape {
  readonly kind: "text";
}
export interface YListShape {
  readonly kind: "list";
}
export interface YRecordShape {
  readonly kind: "record";
  readonly of: YShape;
}
export interface YObjectCodec {
  encode(value: Record<string, unknown>, stored?: unknown): Record<string, unknown>;
  decode(stored: unknown): unknown;
}
export interface YObjectShape {
  readonly kind: "object";
  readonly fields: { readonly [field: string]: YShape };
  readonly codec?: YObjectCodec;
}
export interface YObjectListShape {
  readonly kind: "objects";
  readonly of: YObjectShape;
}
export type YShape =
  YValueShape | YTextShape | YListShape | YRecordShape | YObjectShape | YObjectListShape;

const VALUE: YValueShape = { kind: "value" };
const TEXT: YTextShape = { kind: "text" };
const LIST: YListShape = { kind: "list" };

export const yShape = {
  value: VALUE,
  sharedValue: { kind: "value", sharedObjects: true } as const,
  text: TEXT,
  list: LIST,
  record: <S extends YShape>(of: S): { readonly kind: "record"; readonly of: S } => ({
    kind: "record",
    of,
  }),
  object: <F extends { readonly [field: string]: YShape }>(
    fields: F,
    codec?: YObjectCodec,
  ): { readonly kind: "object"; readonly fields: F; readonly codec?: YObjectCodec } =>
    codec === undefined ? { kind: "object", fields } : { kind: "object", fields, codec },
  objects: <S extends YObjectShape>(of: S): { readonly kind: "objects"; readonly of: S } => ({
    kind: "objects",
    of,
  }),
};

type Key<T> = Extract<keyof T, string>;
type YFieldShape<S extends YObjectShape, K extends string> = K extends keyof S["fields"]
  ? S["fields"][K]
  : YValueShape;
type KeysOfKind<T, S extends YObjectShape, Kind extends YShape["kind"]> = {
  [K in Key<T>]-?: YFieldShape<S, K> extends { readonly kind: Kind } ? K : never;
}[Key<T>];
type IdOf<R> = Extract<keyof R, string>;
type EntryOf<R> = R[keyof R];
type ItemOf<A> = A extends readonly (infer I)[] ? I : never;

/** The accessor for a value of type `T` laid out with shape `S`. Plain values have none. */
export type Accessor<T, S extends YShape> = S extends YObjectShape
  ? ObjectAccessor<T, S>
  : S extends YRecordShape
    ? RecordAccessor<T, S>
    : S extends YListShape
      ? ListAccessor<ItemOf<T>>
      : S extends YObjectListShape
        ? ObjectListAccessor<ItemOf<T>, S["of"]>
        : S extends YTextShape
          ? Y.Text
          : never;

/*
 * Trust boundary. The document is written only through `toY` with typed
 * values, and whole-document reads are validated with zod by the toJSON
 * helpers; accessor reads trust the shape. These are the only casts.
 */
function trusted<T>(value: unknown): T {
  return value as T;
}

/** Wraps a stored shared type in the accessor matching `shape`; `A` is that accessor's type. */
function wrap<A>(raw: unknown, shape: YShape): A | undefined {
  switch (shape.kind) {
    case "object":
      return raw instanceof Y.Map ? trusted(new ObjectAccessor(raw, shape)) : undefined;
    case "record":
      return raw instanceof Y.Map ? trusted(new RecordAccessor(raw, shape)) : undefined;
    case "list":
      return raw instanceof Y.Array ? trusted(new ListAccessor(raw)) : undefined;
    case "objects":
      return raw instanceof Y.Array ? trusted(new ObjectListAccessor(raw, shape.of)) : undefined;
    case "text":
      return raw instanceof Y.Text ? trusted(raw) : undefined;
    case "value":
      return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Deep copy of a JSON-like value, dropping `undefined` object fields. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) out[key] = plain(entry);
    }
    return out;
  }
  return value;
}

/** Converts a JSON value to its Yjs representation according to `shape`. */
export function toY(value: unknown, shape: YShape): unknown {
  switch (shape.kind) {
    case "value":
      if (shape.sharedObjects && isPlainObject(value))
        return new Y.Map(
          Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, toY(v, shape)]),
        );
      return plain(value);
    case "text":
      if (typeof value !== "string") throw new TypeError("Expected a string for a text field");
      return new Y.Text(value);
    case "list":
      if (!Array.isArray(value)) throw new TypeError("Expected an array for a list field");
      {
        const array = new Y.Array<unknown>();
        array.push(value.map(plain));
        return array;
      }
    case "objects":
      if (!Array.isArray(value)) throw new TypeError("Expected an array for an objects field");
      {
        const array = new Y.Array<unknown>();
        array.push(value.map((item) => toY(item, shape.of)));
        return array;
      }
    case "record":
      if (!isPlainObject(value)) throw new TypeError("Expected an object for a record field");
      return new Y.Map(
        Object.entries(value)
          .filter(([, entry]) => entry !== undefined)
          .map(([key, entry]) => [key, toY(entry, shape.of)] as const),
      );
    case "object":
      if (!isPlainObject(value)) throw new TypeError("Expected an object for an object field");
      return new Y.Map(
        Object.entries(shape.codec ? shape.codec.encode(value) : value)
          .filter(([, entry]) => entry !== undefined)
          .map(([key, entry]) => [key, toY(entry, shape.fields[key] ?? VALUE)] as const),
      );
  }
}

/**
 * Lays out `key` of `owner` as a Y.Array of Y.Maps (`objects` shape). Plain object entries are
 * replaced in place by a shared map; entries that already are shared maps are never touched (other
 * peers may be editing them) and entries that are not objects are kept as they are. A no-op on a
 * list already laid out, so migrations and repairs can run it more than once.
 */
export function layoutObjectList(owner: Y.Map<unknown>, key: string, shape: YObjectListShape) {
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

const codecs = new WeakMap<YShape, boolean>();

/** Whether `shape` or a shape nested in it has a codec (cached per shape). */
function hasCodec(shape: YShape): boolean {
  const known = codecs.get(shape);
  if (known !== undefined) return known;
  let found = false;
  if (shape.kind === "object") {
    found = shape.codec !== undefined || Object.values(shape.fields).some(hasCodec);
  } else if (shape.kind === "record" || shape.kind === "objects") {
    found = hasCodec(shape.of);
  }
  codecs.set(shape, found);
  return found;
}

/** Applies the codecs of `shape` (and nested shapes) to stored JSON, giving the JSON type. */
function decode(json: unknown, shape: YShape): unknown {
  if (!hasCodec(shape)) return json;
  switch (shape.kind) {
    case "object": {
      let out = json;
      if (isPlainObject(json)) {
        const fields: Record<string, unknown> = { ...json };
        for (const [key, field] of Object.entries(shape.fields)) {
          if (key in fields) fields[key] = decode(fields[key], field);
        }
        out = fields;
      }
      return shape.codec ? shape.codec.decode(out) : out;
    }
    case "record":
      if (!isPlainObject(json)) return json;
      return Object.fromEntries(
        Object.entries(json).map(([key, entry]) => [key, decode(entry, shape.of)]),
      );
    case "objects":
      return Array.isArray(json) ? json.map((item) => decode(item, shape.of)) : json;
    default:
      return json;
  }
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Writes into `map` the fields of `value` that differ and removes those it lacks. */
function mergeFields(map: Y.Map<unknown>, value: Record<string, unknown>, shape: YObjectShape) {
  for (const key of [...map.keys()]) if (value[key] === undefined) map.delete(key);
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined || (map.has(key) && sameJson(fromY(map.get(key)), entry))) continue;
    map.set(key, toY(entry, shape.fields[key] ?? VALUE));
  }
}

/** Writes into the record `map` the entries of `value` that differ and removes those it lacks. */
function mergeRecord(map: Y.Map<unknown>, value: Record<string, unknown>, shape: YRecordShape) {
  for (const id of [...map.keys()]) if (value[id] === undefined) map.delete(id);
  for (const [id, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    const current = map.get(id);
    if (shape.of.kind === "object" && current instanceof Y.Map && isPlainObject(entry)) {
      mergeFields(current, entry, shape.of);
    } else if (!map.has(id) || !sameJson(fromY(current), entry)) {
      map.set(id, toY(entry, shape.of));
    }
  }
}

/** Converts a stored value (shared type or plain) to a detached JSON copy. */
function fromY(raw: unknown): unknown {
  if (raw instanceof Y.AbstractType) {
    const json: unknown = raw.toJSON();
    // Y.Map and Y.Array return stored plain values by reference.
    return plain(json);
  }
  return plain(raw);
}

/** Typed view over a Y.Map that stores one object with independently mergeable fields. */
export class ObjectAccessor<T, S extends YObjectShape> {
  constructor(
    readonly y: Y.Map<unknown>,
    private readonly shape: S,
  ) {}

  private fieldShape(key: string): YShape {
    return this.shape.fields[key] ?? VALUE;
  }

  get<K extends Key<T>>(key: K): T[K] {
    if (this.shape.codec) {
      const json = this.toJSON() as Record<string, unknown>;
      return trusted(json[key]);
    }
    return trusted(decode(fromY(this.y.get(key)), this.fieldShape(key)));
  }

  set<K extends Key<T>>(key: K, value: T[K], origin: DocOrigin): void {
    this.update(trusted<Partial<T>>({ [key]: value }), origin);
  }

  /**
   * Sets several fields in one transaction; `undefined` removes a field. On an object with a
   * codec, a record field stored as a shared map is merged rather than replaced: only the entries
   * and entry fields that change are written, so peers editing other entries keep their edits.
   */
  update(patch: Partial<T>, origin: DocOrigin): void {
    const fields: Record<string, unknown> = { ...patch };
    const codec = this.shape.codec;
    const stored = codec ? codec.encode(fields, fromY(this.y)) : fields;
    transact(this.y, origin, () => {
      for (const [key, value] of Object.entries(stored)) {
        const shape = this.fieldShape(key);
        const current = this.y.get(key);
        if (value === undefined) this.y.delete(key);
        else if (
          codec &&
          shape.kind === "record" &&
          current instanceof Y.Map &&
          isPlainObject(value)
        )
          mergeRecord(current, value, shape);
        else this.y.set(key, toY(value, shape));
      }
    });
  }

  object<K extends KeysOfKind<T, S, "object">>(
    key: K,
  ): ObjectAccessor<NonNullable<T[K]>, Extract<YFieldShape<S, K>, YObjectShape>> | undefined {
    return wrap(this.y.get(key), this.fieldShape(key));
  }

  record<K extends KeysOfKind<T, S, "record">>(
    key: K,
  ): RecordAccessor<NonNullable<T[K]>, Extract<YFieldShape<S, K>, YRecordShape>> | undefined {
    return wrap(this.y.get(key), this.fieldShape(key));
  }

  list<K extends KeysOfKind<T, S, "list">>(key: K): ListAccessor<ItemOf<T[K]>> | undefined {
    return wrap(this.y.get(key), this.fieldShape(key));
  }

  objects<K extends KeysOfKind<T, S, "objects">>(
    key: K,
  ):
    | ObjectListAccessor<ItemOf<T[K]>, Extract<YFieldShape<S, K>, YObjectListShape>["of"]>
    | undefined {
    return wrap(this.y.get(key), this.fieldShape(key));
  }

  text<K extends KeysOfKind<T, S, "text">>(key: K): Y.Text | undefined {
    return wrap(this.y.get(key), this.fieldShape(key));
  }

  /** Unvalidated JSON view; use the document-level toJSON helpers to validate. */
  toJSON(): T {
    return trusted(decode(fromY(this.y), this.shape));
  }
}

/** Typed view over a Y.Map keyed by id (`Record<Id, Entry>`). */
export class RecordAccessor<R, S extends YRecordShape> {
  constructor(
    readonly y: Y.Map<unknown>,
    private readonly shape: S,
  ) {}

  get size(): number {
    return this.y.size;
  }

  ids(): IdOf<R>[] {
    return trusted([...this.y.keys()]);
  }

  has(id: IdOf<R>): boolean {
    return this.y.has(id);
  }

  /** JSON value of an entry. */
  get(id: IdOf<R>): EntryOf<R> | undefined {
    return this.y.has(id) ? trusted(decode(fromY(this.y.get(id)), this.shape.of)) : undefined;
  }

  /** Accessor for an entry stored as a shared type. */
  at(id: IdOf<R>): Accessor<EntryOf<R>, S["of"]> | undefined {
    return wrap(this.y.get(id), this.shape.of);
  }

  set(id: IdOf<R>, entry: EntryOf<R>, origin: DocOrigin): void {
    transact(this.y, origin, () => {
      this.y.set(id, toY(entry, this.shape.of));
    });
  }

  delete(id: IdOf<R>, origin: DocOrigin): void {
    transact(this.y, origin, () => {
      this.y.delete(id);
    });
  }

  toJSON(): R {
    return trusted(decode(fromY(this.y), this.shape));
  }
}

/** Typed view over a Y.Array of plain values. */
export class ListAccessor<I> {
  constructor(readonly y: Y.Array<unknown>) {}

  get length(): number {
    return this.y.length;
  }

  get(index: number): I | undefined {
    return index >= 0 && index < this.y.length ? trusted(fromY(this.y.get(index))) : undefined;
  }

  indexOf(item: I): number {
    return this.y.toArray().indexOf(item);
  }

  push(items: readonly I[], origin: DocOrigin): void {
    transact(this.y, origin, () => {
      this.y.push(items.map(plain));
    });
  }

  insert(index: number, items: readonly I[], origin: DocOrigin): void {
    transact(this.y, origin, () => {
      this.y.insert(index, items.map(plain));
    });
  }

  delete(index: number, length: number, origin: DocOrigin): void {
    transact(this.y, origin, () => {
      this.y.delete(index, length);
    });
  }

  toArray(): I[] {
    return trusted(fromY(this.y));
  }
}

/**
 * Typed view over a Y.Array whose items are Y.Maps (`objects` shape). Items written by older
 * schemas may still be plain values: `get` and `toArray` read both, `at` only returns shared items.
 */
export class ObjectListAccessor<I, S extends YObjectShape> {
  constructor(
    readonly y: Y.Array<unknown>,
    private readonly shape: S,
  ) {}

  get length(): number {
    return this.y.length;
  }

  get(index: number): I | undefined {
    if (index < 0 || index >= this.y.length) return undefined;
    return trusted(decode(fromY(this.y.get(index)), this.shape));
  }

  /** Accessor for the item at `index`; undefined when out of range or stored as a plain value. */
  at(index: number): ObjectAccessor<I, S> | undefined {
    if (index < 0 || index >= this.y.length) return undefined;
    return wrap(this.y.get(index), this.shape);
  }

  push(items: readonly I[], origin: DocOrigin): void {
    transact(this.y, origin, () => {
      this.y.push(items.map((item) => toY(item, this.shape)));
    });
  }

  insert(index: number, items: readonly I[], origin: DocOrigin): void {
    transact(this.y, origin, () => {
      this.y.insert(
        index,
        items.map((item) => toY(item, this.shape)),
      );
    });
  }

  delete(index: number, length: number, origin: DocOrigin): void {
    transact(this.y, origin, () => {
      this.y.delete(index, length);
    });
  }

  toArray(): I[] {
    return trusted((fromY(this.y) as unknown[]).map((item) => decode(item, this.shape)));
  }
}

/** Typed view over a document whose top-level types are Y.Text fields (page and component sources). */
export class TextDocAccessor<F extends string> {
  constructor(
    readonly doc: Y.Doc,
    readonly fields: readonly F[],
  ) {}

  text(field: F): Y.Text {
    return this.doc.getText(field);
  }

  get(field: F): string {
    return this.text(field).toJSON();
  }

  /** Replaces the whole content of a field. Prefer incremental edits on `text(field)` for typing. */
  replace(field: F, value: string, origin: DocOrigin): void {
    transact(this.doc, origin, () => {
      const text = this.text(field);
      text.delete(0, text.length);
      text.insert(0, value);
    });
  }

  /** Unvalidated JSON view; use the document-level toJSON helpers to validate. */
  toJSON(): Record<F, string> {
    const out: Partial<Record<F, string>> = {};
    for (const field of this.fields) out[field] = this.get(field);
    return trusted(out);
  }
}
