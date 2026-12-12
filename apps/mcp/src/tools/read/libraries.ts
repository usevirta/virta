import {
  componentSourceToJSON,
  migrateDoc,
  projectDoc,
  readComponents,
  type ComponentSource,
  type Component,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  docCheckpoints,
  libraries,
  libraryVersions,
  libraryVersionSources,
  projectLibraryLinks,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@virta/schema/errors";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import * as Y from "yjs";
import { MAX_LINKED_LIBRARIES } from "./common";
import type { McpActor } from "../registry";

/**
 * Components of the project's own library (in the project document) and of the global libraries
 * linked to it (07 · Global library). A linked library is read as published: at the version the
 * project pins, or the latest one when it follows updates; drafts never reach projects.
 */

export type LibraryRef =
  { kind: "project" } | { kind: "linked"; id: string; name: string; version: number | null };

export type LibraryComponent = {
  library: LibraryRef;
  component: Component;
  /** The published version it was read from (linked libraries). */
  versionId?: string;
};

export type LinkedLibrary = {
  id: string;
  name: string;
  /** The version the project reads, or null when the library has none published. */
  version: { id: string; number: number; checkpointId: string } | null;
  /** True when the project stays on `version` instead of following new ones. */
  pinned: boolean;
};

/** Largest published checkpoint (library or component source) a read loads. */
export const MAX_CHECKPOINT_BYTES = 8 * 1024 * 1024;
/** Most bytes of published components kept in memory, least recently read evicted first. */
const VERSION_CACHE_BYTES = 32 * 1024 * 1024;
/** Most library checkpoints decoded at once by one read. */
const DECODE_CONCURRENCY = 2;

/** A map that keeps at most `budget` bytes of values, least recently read evicted first. */
export class ByteLru<V> {
  private readonly entries = new Map<string, { value: V; bytes: number }>();
  private total = 0;

  constructor(
    private readonly budget: number,
    private readonly weigh: (value: V) => number,
  ) {}

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    // Re-inserted, so the map's order stays least recently read first.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  /** Keeps `value` unless it alone is over the budget, evicting the oldest entries to fit. */
  set(key: string, value: V): void {
    const bytes = this.weigh(value);
    this.delete(key);
    if (bytes > this.budget) return;
    this.entries.set(key, { value, bytes });
    this.total += bytes;
    for (const [oldest, entry] of this.entries) {
      if (this.total <= this.budget) break;
      this.entries.delete(oldest);
      this.total -= entry.bytes;
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.total -= entry.bytes;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  clear(): void {
    this.entries.clear();
    this.total = 0;
  }

  get bytes(): number {
    return this.total;
  }
}

/**
 * Components of published versions, by version id: versions never change, so they are kept once
 * read, within a byte budget (an entry weighs its serialized components).
 */
export const versionCache = new ByteLru<Component[]>(
  VERSION_CACHE_BYTES,
  (components) => JSON.stringify(components).length,
);

function tooLarge(what: string): ValidationError {
  return new ValidationError(
    [
      {
        path: [],
        code: "too_large",
        message: `${what} exceeds ${String(MAX_CHECKPOINT_BYTES)} bytes and is not read`,
      },
    ],
    `${what} too large`,
  );
}

/** The state of a checkpoint, refused unread when it is over the byte budget. */
async function checkpointState(
  db: Db,
  where: SQL | undefined,
  what: string,
  from: "version" | "source",
): Promise<Uint8Array | null> {
  const bytes = sql<number>`octet_length(${docCheckpoints.state})`.mapWith(Number);
  const [size] =
    from === "version"
      ? await db.select({ bytes }).from(docCheckpoints).where(where)
      : await db
          .select({ bytes })
          .from(libraryVersionSources)
          .innerJoin(docCheckpoints, eq(docCheckpoints.id, libraryVersionSources.docCheckpointId))
          .where(where);
  if (!size) return null;
  if (size.bytes > MAX_CHECKPOINT_BYTES) throw tooLarge(what);
  const [row] =
    from === "version"
      ? await db.select({ state: docCheckpoints.state }).from(docCheckpoints).where(where)
      : await db
          .select({ state: docCheckpoints.state })
          .from(libraryVersionSources)
          .innerJoin(docCheckpoints, eq(docCheckpoints.id, libraryVersionSources.docCheckpointId))
          .where(where);
  return row?.state ?? null;
}

/** Components of the project's own library, live. */
export function projectComponents(project: ProjectDocAccessor): Component[] {
  return readComponents(project);
}

/** The libraries linked to a project, in name order, each with the version the project reads. */
export async function linkedLibraries(
  db: Db,
  projectId: string,
  workspaceId: string,
  limit = MAX_LINKED_LIBRARIES,
): Promise<LinkedLibrary[]> {
  const links = await db
    .select({
      id: libraries.id,
      name: libraries.name,
      pinnedVersionId: projectLibraryLinks.pinnedVersionId,
    })
    .from(projectLibraryLinks)
    .innerJoin(libraries, eq(libraries.id, projectLibraryLinks.libraryId))
    // A link never reaches a library of another workspace.
    .where(
      and(eq(projectLibraryLinks.projectId, projectId), eq(libraries.workspaceId, workspaceId)),
    )
    .orderBy(libraries.name, libraries.id)
    .limit(limit);
  return Promise.all(
    links.map(async (link) => ({
      id: link.id,
      name: link.name,
      version: await publishedVersion(db, link.id, link.pinnedVersionId),
      pinned: link.pinnedVersionId !== null,
    })),
  );
}

/** The pinned version of a library, or its latest one; null when none is published. */
async function publishedVersion(
  db: Db,
  libraryId: string,
  pinnedVersionId: string | null,
): Promise<LinkedLibrary["version"]> {
  const [row] = await db
    .select({
      id: libraryVersions.id,
      number: libraryVersions.number,
      checkpointId: libraryVersions.docCheckpointId,
    })
    .from(libraryVersions)
    .where(
      pinnedVersionId === null
        ? eq(libraryVersions.libraryId, libraryId)
        : and(eq(libraryVersions.libraryId, libraryId), eq(libraryVersions.id, pinnedVersionId)),
    )
    .orderBy(desc(libraryVersions.number))
    .limit(1);
  return row ?? null;
}

/** Components of a published library version, read from its checkpoint. */
export async function versionComponents(
  db: Db,
  version: NonNullable<LinkedLibrary["version"]>,
): Promise<Component[]> {
  const hit = versionCache.get(version.id);
  if (hit) return hit;
  const state = await checkpointState(
    db,
    eq(docCheckpoints.id, version.checkpointId),
    "The library version",
    "version",
  );
  if (!state) return [];
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state, "system");
    // A version published before a schema change is read in the current layout.
    migrateDoc(doc);
    const components = readComponents(projectDoc(doc));
    versionCache.set(version.id, components);
    return components;
  } finally {
    doc.destroy();
  }
}

/** A component's sources as published in a library version; null when the version has none. */
export async function versionSource(
  db: Db,
  versionId: string,
  componentId: string,
): Promise<ComponentSource | null> {
  const state = await checkpointState(
    db,
    and(
      eq(libraryVersionSources.versionId, versionId),
      eq(libraryVersionSources.componentId, componentId),
    ),
    "The component source",
    "source",
  );
  if (!state) return null;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state, "system");
    return componentSourceToJSON(doc);
  } finally {
    doc.destroy();
  }
}

/** `run` over `items`, at most `limit` at a time, results in the items' order. */
async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function linkedComponents(db: Db, library: LinkedLibrary): Promise<LibraryComponent[]> {
  const ref: LibraryRef = {
    kind: "linked",
    id: library.id,
    name: library.name,
    version: library.version?.number ?? null,
  };
  const { version } = library;
  if (!version) return Promise.resolve([]);
  return versionComponents(db, version).then((components) =>
    components.map((component) => ({ library: ref, component, versionId: version.id })),
  );
}

/**
 * Components of the project's library and of its linked libraries, in that order; with
 * `library`, of that library only ("project", or a linked library's id), loading nothing else.
 * Linked versions are decoded a few at a time.
 */
export async function libraryComponents(
  db: Db,
  project: ProjectDocAccessor,
  projectId: string,
  workspaceId: string,
  library?: string,
): Promise<LibraryComponent[]> {
  const own =
    library === undefined || library === "project"
      ? projectComponents(project).map((component) => ({
          library: { kind: "project" } as const,
          component,
        }))
      : [];
  if (library === "project") return own;
  const linked = (await linkedLibraries(db, projectId, workspaceId)).filter(
    (candidate) => library === undefined || candidate.id === library,
  );
  const fromLinks = await mapLimited(linked, DECODE_CONCURRENCY, (candidate) =>
    linkedComponents(db, candidate),
  );
  return [...own, ...fromLinks.flat()];
}

export type LibraryAccess = {
  id: string;
  name: string;
  scope: "workspace" | "project";
  projectId: string | null;
  version: LinkedLibrary["version"];
};

/**
 * A global or project library the caller can read: in the credential's workspace (any other is
 * `forbidden`), with the user still a member of it. Its published content is what projects see.
 */
export async function readableLibrary(
  db: Db,
  actor: McpActor,
  libraryId: string,
): Promise<LibraryAccess> {
  const [library] = await db
    .select({
      id: libraries.id,
      name: libraries.name,
      scope: libraries.scope,
      projectId: libraries.projectId,
      workspaceId: libraries.workspaceId,
      member: workspaceMembers.role,
    })
    .from(libraries)
    .leftJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, libraries.workspaceId),
        eq(workspaceMembers.userId, actor.userId),
      ),
    )
    .where(eq(libraries.id, libraryId));
  if (!library) throw new NotFoundError("Library not found");
  if (library.workspaceId !== actor.workspaceId || library.member === null) {
    throw new ForbiddenError("The library is outside the credential's workspace");
  }
  return {
    id: library.id,
    name: library.name,
    scope: library.scope,
    projectId: library.projectId,
    version: await publishedVersion(db, library.id, null),
  };
}
