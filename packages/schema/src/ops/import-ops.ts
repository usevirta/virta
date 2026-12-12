import {
  ExternalImport,
  ExternalTag,
  ImportId,
  newId,
  transact,
  type AssetId,
  type DocOrigin,
  type ProjectDocAccessor,
} from "../index";
import { setWriteTailwind } from "./visual-editor-ops";

/*
 * External imports of a project (07 · External libraries): CSS sheets and ESM bundles stored as
 * assets and loaded by every frame, pinned to their bytes. Tailwind configuration lives inline.
 * Git imports are managed by the Git build service.
 */

export type ImportEntry = { id: ImportId; entry: ExternalImport };

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Older ESM entries could declare arbitrary tag names. Keep their valid declarations. */
function readStoredImport(raw: ExternalImport | undefined): ExternalImport | undefined {
  if (
    raw?.kind === "esm" &&
    Array.isArray(raw.registers) &&
    raw.registers.every((tag) => typeof tag === "string")
  ) {
    const registers = raw.registers.filter((tag) => ExternalTag.safeParse(tag).success);
    return ExternalImport.safeParse({ ...raw, registers }).data;
  }
  return ExternalImport.safeParse(raw).data;
}

/** Every valid import of the project by id (invalid entries from peers are left out). */
export function readImports(project: ProjectDocAccessor): ImportEntry[] {
  return Object.entries(project.imports.toJSON())
    .flatMap(([id, raw]) => {
      const key = ImportId.safeParse(id);
      const entry = readStoredImport(raw);
      return key.success && entry ? [{ id: key.data, entry }] : [];
    })
    .sort(byId);
}

/** What a frame loads for one import: the asset, the bytes it must have, where it may connect. */
export type PinnedImport = {
  id: ImportId;
  kind: "css" | "esm";
  assetId: AssetId;
  sha256: string;
  origins: readonly string[];
};

/**
 * The CSS and ESM imports frames load, by id: enabled ones pinned to a SHA-256 only (an import
 * without one is never loaded).
 */
export function pinnedImports(project: ProjectDocAccessor): PinnedImport[] {
  return readImports(project).flatMap(({ id, entry }) =>
    (entry.kind === "css" || entry.kind === "esm") &&
    entry.enabled !== false &&
    entry.sha256 !== undefined
      ? [
          {
            id,
            kind: entry.kind,
            assetId: entry.assetId,
            sha256: entry.sha256,
            origins: entry.origins ?? [],
          },
        ]
      : [],
  );
}

/** A tag a loaded ESM import registers: an "external" component of the panel. */
export type ExternalComponent = { importId: ImportId; tag: string; importName: string };

/**
 * The valid tags of the ESM imports frames load (enabled and pinned), each once (the first import
 * by id wins).
 */
export function externalComponents(project: ProjectDocAccessor): ExternalComponent[] {
  const seen = new Set<string>();
  const found: ExternalComponent[] = [];
  for (const { id, entry } of readImports(project)) {
    if (entry.kind !== "esm" || entry.enabled === false || entry.sha256 === undefined) continue;
    for (const tag of entry.registers) {
      if (seen.has(tag)) continue;
      seen.add(tag);
      found.push({ importId: id, tag, importName: entry.name ?? tag });
    }
  }
  return found;
}

export type NewImport =
  | { kind: "tailwind"; css: string; version: string }
  | {
      kind: "css";
      assetId: AssetId;
      name: string;
      sha256: string;
      origins?: readonly string[];
    }
  | {
      kind: "esm";
      assetId: AssetId;
      name: string;
      sha256: string;
      registers: readonly string[];
      origins?: readonly string[];
    };

export function activateTailwind(
  project: ProjectDocAccessor,
  id: ImportId,
  config: Extract<NewImport, { kind: "tailwind" }>,
  origin: DocOrigin = "user",
) {
  transact(project.doc, origin, () => {
    project.imports.set(id, ExternalImport.parse(config), origin);
    setWriteTailwind(project, true, origin);
  });
}

/** Adds an import and returns its new id. */
export function addImport(
  project: ProjectDocAccessor,
  input: NewImport,
  origin: DocOrigin = "user",
): ImportId {
  const id = ImportId.parse(newId<"ImportId">());
  if (input.kind === "tailwind") {
    activateTailwind(project, id, input, origin);
    return id;
  }
  const { kind, assetId, name, sha256 } = input;
  const origins = input.origins?.length ? { origins: [...input.origins] } : {};
  const entry = ExternalImport.parse(
    kind === "esm"
      ? { kind, assetId, name, sha256, registers: [...input.registers], ...origins }
      : { kind, assetId, name, sha256, ...origins },
  );
  transact(project.doc, origin, () => {
    project.imports.set(id, entry, origin);
  });
  return id;
}

export function removeImport(
  project: ProjectDocAccessor,
  id: ImportId,
  origin: DocOrigin = "user",
): boolean {
  if (!project.imports.has(id)) return false;
  transact(project.doc, origin, () => {
    project.imports.delete(id, origin);
  });
  return true;
}

/** Enables or disables a stored import without losing its configuration. */
export function setImportEnabled(
  project: ProjectDocAccessor,
  id: ImportId,
  enabled: boolean,
  origin: DocOrigin = "user",
): boolean {
  const entry = readStoredImport(project.imports.get(id));
  if (!entry || entry.kind === "git") return false;
  if ((entry.enabled ?? true) === enabled) return false;
  if (entry.kind === "tailwind" && enabled) {
    activateTailwind(
      project,
      id,
      { kind: entry.kind, css: entry.css, version: entry.version },
      origin,
    );
    return true;
  }
  const next: typeof entry = { ...entry, enabled };
  if (enabled) delete next.enabled;
  transact(project.doc, origin, () => {
    project.imports.set(id, next, origin);
  });
  return true;
}
