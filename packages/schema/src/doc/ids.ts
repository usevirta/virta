import { customAlphabet } from "nanoid";
import { z } from "zod";

/** Alphabet for document object ids and vids: lowercase alphanumeric, safe in URLs, CSS selectors, HTML attributes and case-insensitive stores. */
export const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
export const ID_LENGTH = 12;
export const VID_LENGTH = 8;

const generateId = customAlphabet(ID_ALPHABET, ID_LENGTH);
const generateVid = customAlphabet(ID_ALPHABET, VID_LENGTH);

/** Reading accepts any 12-char url-safe id; generation always uses ID_ALPHABET. */
const docId = z.string().regex(/^[A-Za-z0-9_-]{12}$/);

export const BoardId = docId.brand<"BoardId">();
export type BoardId = z.infer<typeof BoardId>;
export const NodeId = docId.brand<"NodeId">();
export type NodeId = z.infer<typeof NodeId>;
export const PageId = docId.brand<"PageId">();
export type PageId = z.infer<typeof PageId>;
export const SnapshotId = docId.brand<"SnapshotId">();
export type SnapshotId = z.infer<typeof SnapshotId>;
export const FlowId = docId.brand<"FlowId">();
export type FlowId = z.infer<typeof FlowId>;
export const StartId = docId.brand<"StartId">();
export type StartId = z.infer<typeof StartId>;
export const ImportId = docId.brand<"ImportId">();
export type ImportId = z.infer<typeof ImportId>;
export const CollectionId = docId.brand<"CollectionId">();
export type CollectionId = z.infer<typeof CollectionId>;
export const ModeId = docId.brand<"ModeId">();
export type ModeId = z.infer<typeof ModeId>;
export const StyleId = docId.brand<"StyleId">();
export type StyleId = z.infer<typeof StyleId>;
export const ComponentId = docId.brand<"ComponentId">();
export type ComponentId = z.infer<typeof ComponentId>;
export const VarId = docId.brand<"VarId">();
export type VarId = z.infer<typeof VarId>;
export const IconSetId = docId.brand<"IconSetId">();
export type IconSetId = z.infer<typeof IconSetId>;

/** Entities backed by a database row use UUIDs. */
export const UserId = z.uuid().brand<"UserId">();
export type UserId = z.infer<typeof UserId>;
export const LibraryId = z.uuid().brand<"LibraryId">();
export type LibraryId = z.infer<typeof LibraryId>;
export const AssetId = z.uuid().brand<"AssetId">();
export type AssetId = z.infer<typeof AssetId>;
/** Id of a `docs` row: each collaborative document (project, library, page or component source) is keyed by it. */
export const DocId = z.uuid().brand<"DocId">();
export type DocId = z.infer<typeof DocId>;

/** Stable element identifier stored in `data-vid`; also used in `.virta-<vid>` class names. */
export const Vid = z
  .string()
  .regex(/^[0-9a-z]{8}$/)
  .brand<"Vid">();
export type Vid = z.infer<typeof Vid>;

export function newId<T extends string = string>(): string & z.BRAND<T> {
  return generateId() as string & z.BRAND<T>;
}

export function newVid(): Vid {
  return generateVid() as Vid;
}

/** Project asset aliases (`asset://@<alias>`, 09 · References) the signing endpoint accepts. */
export const ASSET_ALIAS_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
