import { z } from "zod";
import { AssetId } from "./ids";
import { ComponentTag } from "./library";

/** Lowercase hex SHA-256 of a file: the bytes an import is pinned to. */
export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";

/**
 * A plain https origin in its normalized form (`https://host[:port]`, lowercase DNS name): no
 * path, credentials, wildcard or other character that would change a CSP source expression.
 */
export const ImportOrigin = z
  .string()
  .max(260)
  .regex(new RegExp(`^https://${LABEL}(?:\\.${LABEL})*(?::[1-9][0-9]{0,4})?$`));

/**
 * One origin of the workspace allowlist (14 · Security), managed by the workspace admins on the
 * server: a declared import origin reaches the frame CSP only when it is listed here, for styles,
 * fonts, images and media, and for `connect-src` only with `allowConnect`.
 */
export const ImportOriginRule = z
  .object({ origin: ImportOrigin, allowConnect: z.boolean() })
  .strict();
export type ImportOriginRule = z.infer<typeof ImportOriginRule>;

export function allowedRule(rules: readonly ImportOriginRule[], origin: string) {
  return rules.find((rule) => rule.origin === origin);
}
export const MAX_TAILWIND_SOURCE_BYTES = 64 * 1024;
export const IMPORT_ORIGIN_ALLOWLIST_MAX = 50;

/** The workspace allowlist: each origin once. */
export const ImportOriginAllowlist = z
  .array(ImportOriginRule)
  .max(IMPORT_ORIGIN_ALLOWLIST_MAX)
  .refine((rules) => new Set(rules.map((rule) => rule.origin)).size === rules.length, {
    message: "Each origin once",
  });

/**
 * `workspaces.settings` (managed by the workspace admins): what is missing or does not parse reads
 * as its default, so one bad value never hides the others.
 */
export const WorkspaceSettings = z.object({ importOrigins: ImportOriginAllowlist });
export type WorkspaceSettings = z.infer<typeof WorkspaceSettings>;

/** The import origin allowlist stored in `workspaces.settings`; empty when there is none. */
export function readImportAllowlist(settings: unknown): ImportOriginRule[] {
  const value =
    settings && typeof settings === "object" && "importOrigins" in settings
      ? settings.importOrigins
      : undefined;
  return ImportOriginAllowlist.safeParse(value).data ?? [];
}

/**
 * What the CSS and ESM imports share (07 · External libraries, 14 · Security). `sha256` pins the
 * asset's bytes: frames load the file with that integrity, and an import without it is never
 * loaded. `origins` are the https origins the imported code asks to reach (fonts, APIs): they reach
 * the frames' CSP only through the workspace allowlist (`ImportOriginRule`), never on their own.
 * `enabled: false` keeps the import without loading it.
 */
const pinnedAsset = {
  assetId: AssetId,
  /** The file's name when it was added, as shown in the lists. */
  name: z.string().optional(),
  sha256: Sha256Hex.optional(),
  origins: z.array(ImportOrigin).max(IMPORT_ORIGIN_ALLOWLIST_MAX).optional(),
  enabled: z.boolean().optional(),
};

/** Stored in `ProjectDoc.imports`, keyed by `ImportId`. */
export const ExternalImport = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("css"), ...pinnedAsset }),
  z.object({
    kind: z.literal("tailwind"),
    version: z.string(),
    css: z.string(),
    enabled: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("esm"),
    ...pinnedAsset,
    /** Custom element names the bundle registers: the "external" components of the panel. */
    registers: z.array(ComponentTag),
  }),
  z.object({
    kind: z.literal("git"),
    repo: z.string(),
    ref: z.string(),
    entry: z.string(),
    build: z.enum(["none", "vite"]),
  }),
]);
export type ExternalImport = z.infer<typeof ExternalImport>;

/** A tag an ESM import may declare: a custom element name, never a `virta-` one. */
export const ExternalTag = ComponentTag;
