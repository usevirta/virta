import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import * as Y from "yjs";
import {
  libraries,
  projectLibraryLinks,
  projectLibraryComponentPins,
  docCheckpoints,
  libraryVersions,
  libraryVersionSources,
  type Db,
} from "../db";
import { ConflictError, NotFoundError } from "../errors";
import { componentSourceToJSON, projectDoc, renderableComponents } from "../ydoc";

import { libraryState, type LibraryState } from "./library-state";
import type { Component, ComponentSource, LibraryContent, TokenSet } from "../doc";

/** A component of a published version with its template, css and js. */
export type VersionComponent = { component: Component; source: ComponentSource };

/** What a published version holds, as projects read it. */
export type VersionContent = {
  /** Components instances render with, by component id. */
  components: ReadonlyMap<string, VersionComponent>;
  /** The token set of the version, as stored (validated by the readers). */
  tokens: TokenSet;
  iconSets: LibraryContent["iconSets"];
  /** The version's comparable state (`libraryState`), for update diffs. */
  state: LibraryState;
};

type Executor = Pick<Db, "select">;
export type LinkRow = {
  libraryId: string;
  name: string;
  prefix: string | null;
  pinnedVersionId: string | null;
};

type Effective = {
  components: Map<string, VersionComponent>;
  tokens: unknown;
  state: LibraryState;
};

export const versionComponentDto = (entry: VersionComponent) => ({
  ...entry.component,
  ...entry.source,
});

/** Versions kept in memory: each is a few checkpoints decoded once. */
const CACHE_SIZE = 64;

const EMPTY_SOURCE: ComponentSource = { template: "", css: "", js: "" };

/**
 * The content of published library versions (07 · Global library, M5-12), read from the version's
 * checkpoints (the library document and each component source, `library_version_sources`) and
 * kept per version id: a version never changes once published, so its decoded content is shared
 * by every project pinned to it and only the versions asked for are ever loaded.
 */
export class PublishedLibraries {
  private readonly cache = new Map<string, Promise<VersionContent>>();

  constructor(private readonly db: Db) {}

  /** The content of version `versionId` (`not_found` when it does not exist). */
  content(versionId: string): Promise<VersionContent> {
    const cached = this.cache.get(versionId);
    if (cached) {
      this.cache.delete(versionId);
      this.cache.set(versionId, cached);
      return cached;
    }
    const loading = this.load(versionId);
    this.cache.set(versionId, loading);
    // A failed load is not kept: the next request tries again.
    loading.catch(() => {
      if (this.cache.get(versionId) === loading) this.cache.delete(versionId);
    });
    if (this.cache.size > CACHE_SIZE) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
    return loading;
  }

  /** Read just the root checkpoint when resolving the names of pinned instances. */
  async tags(db: Pick<Db, "select">, versionId: string, remaining: number) {
    const [row] = await db
      .select({ state: docCheckpoints.state })
      .from(libraryVersions)
      .innerJoin(docCheckpoints, eq(docCheckpoints.id, libraryVersions.docCheckpointId))
      .where(
        sql`${libraryVersions.id} = ${versionId} and octet_length(${docCheckpoints.state}) <= ${remaining}`,
      );
    if (!row) throw new ConflictError("Pinned version exceeds the copy size limit");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, row.state);
    const tags = new Map<string, string>(
      renderableComponents(projectDoc(doc)).map((c) => [c.id, c.tag]),
    );
    doc.destroy();
    return { tags, bytes: row.state.length };
  }

  async load(
    versionId: string,
    db: Pick<Db, "select"> = this.db,
    maxBytes?: number,
  ): Promise<VersionContent> {
    const [version] = await db
      .select({ checkpointId: libraryVersions.docCheckpointId })
      .from(libraryVersions)
      .where(eq(libraryVersions.id, versionId));
    if (!version) throw new NotFoundError("Library version not found");
    if (maxBytes !== undefined) {
      const componentCheckpoints = db
        .select({ id: libraryVersionSources.docCheckpointId })
        .from(libraryVersionSources)
        .where(eq(libraryVersionSources.versionId, versionId));
      const [size] = await db
        .select({
          bytes: sql<number>`coalesce(sum(octet_length(${docCheckpoints.state})), 0)`.mapWith(
            Number,
          ),
        })
        .from(docCheckpoints)
        .where(
          or(
            eq(docCheckpoints.id, version.checkpointId),
            inArray(docCheckpoints.id, componentCheckpoints),
          ),
        );
      if (!size || size.bytes > maxBytes)
        throw new ConflictError("Version exceeds the copy size limit");
    }
    const sources = await db
      .select({
        componentId: libraryVersionSources.componentId,
        checkpointId: libraryVersionSources.docCheckpointId,
      })
      .from(libraryVersionSources)
      .where(eq(libraryVersionSources.versionId, versionId));
    const checkpoints = await db
      .select({ id: docCheckpoints.id, state: docCheckpoints.state })
      .from(docCheckpoints)
      .where(
        inArray(docCheckpoints.id, [
          version.checkpointId,
          ...sources.map((row) => row.checkpointId),
        ]),
      );
    const states = new Map(checkpoints.map((row) => [row.id, row.state]));
    const rootState = states.get(version.checkpointId);
    if (!rootState) throw new NotFoundError("Version checkpoint not found");
    const root = new Y.Doc();
    Y.applyUpdate(root, rootState);
    const contents = new Map<string, ComponentSource>();
    for (const row of sources) {
      const state = states.get(row.checkpointId);
      if (!state) continue;
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state);
      contents.set(row.componentId, componentSourceToJSON(doc));
      doc.destroy();
    }
    const project = projectDoc(root);
    const components = new Map<string, VersionComponent>();
    for (const component of renderableComponents(project)) {
      if (maxBytes !== undefined && !contents.has(component.id))
        throw new ConflictError("Published component source is missing");
      components.set(component.id, {
        component,
        source: contents.get(component.id) ?? EMPTY_SOURCE,
      });
    }
    const content = {
      components,
      iconSets: project.library.get("iconSets"),
      tokens: project.tokens.toJSON(),
      state: libraryState(root, contents),
    };
    root.destroy();
    return content;
  }

  links(executor: Executor, projectId: string): Promise<LinkRow[]> {
    return executor
      .select({
        libraryId: projectLibraryLinks.libraryId,
        name: libraries.name,
        prefix: libraries.prefix,
        pinnedVersionId: projectLibraryLinks.pinnedVersionId,
      })
      .from(projectLibraryLinks)
      .innerJoin(libraries, eq(libraries.id, projectLibraryLinks.libraryId))
      .where(eq(projectLibraryLinks.projectId, projectId))
      .orderBy(asc(libraries.name), asc(libraries.id));
  }
  async latest(
    executor: Executor,
    libraryId: string,
  ): Promise<{ id: string; number: number; changelog: string; publishedAt: string } | null> {
    const [row] = await executor
      .select({
        id: libraryVersions.id,
        number: libraryVersions.number,
        changelog: libraryVersions.changelog,
        publishedAt: libraryVersions.publishedAt,
      })
      .from(libraryVersions)
      .where(eq(libraryVersions.libraryId, libraryId))
      .orderBy(desc(libraryVersions.number))
      .limit(1);
    return row ? { ...row, publishedAt: row.publishedAt.toISOString() } : null;
  }
  componentPins(executor: Executor, projectId: string, libraryId: string) {
    return executor
      .select({
        componentId: projectLibraryComponentPins.componentId,
        versionId: projectLibraryComponentPins.versionId,
        number: libraryVersions.number,
      })
      .from(projectLibraryComponentPins)
      .innerJoin(libraryVersions, eq(libraryVersions.id, projectLibraryComponentPins.versionId))
      .where(
        and(
          eq(projectLibraryComponentPins.projectId, projectId),
          eq(projectLibraryComponentPins.libraryId, libraryId),
        ),
      )
      .orderBy(asc(projectLibraryComponentPins.componentId));
  }
  /**
   * What the project reads of a linked library: each component at its own pin when it has one,
   * at the link's version otherwise, and the tokens at the link's version. Null when the library
   * has no version to read.
   */
  async effective(executor: Executor, projectId: string, link: LinkRow): Promise<Effective | null> {
    const versionId =
      link.pinnedVersionId ?? (await this.latest(executor, link.libraryId))?.id ?? null;
    if (versionId === null) return null;
    const base = await this.content(versionId);
    const components = new Map(base.components);
    const state: LibraryState = {
      components: new Map(base.state.components),
      tokens: base.state.tokens,
    };
    const pins = await this.componentPins(executor, projectId, link.libraryId);
    for (const pin of pins) {
      const pinned = await this.content(pin.versionId);
      const component = pinned.components.get(pin.componentId);
      const entry = pinned.state.components.get(pin.componentId);
      if (component) components.set(pin.componentId, component);
      else components.delete(pin.componentId);
      if (entry) state.components.set(pin.componentId, entry);
      else state.components.delete(pin.componentId);
    }
    return { components, tokens: base.tokens, state };
  }
  async linked(projectId: string) {
    const rows = await this.links(this.db, projectId);
    const result = [];
    for (const row of rows) {
      const effective = await this.effective(this.db, projectId, row);
      result.push({
        libraryId: row.libraryId,
        name: row.name,
        prefix: row.prefix ?? "",
        components: effective ? [...effective.components.values()].map(versionComponentDto) : [],
        tokens: effective?.tokens ?? {},
      });
    }
    return result;
  }
}
