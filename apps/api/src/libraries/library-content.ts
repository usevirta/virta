import { Inject, Injectable } from "@nestjs/common";
import {
  componentSourceToJSON,
  projectDoc,
  renderableComponents,
  type Component,
  type ComponentSource,
} from "@virta/schema";
import { docCheckpoints, libraryVersions, libraryVersionSources, type Db } from "@virta/schema/db";
import { NotFoundError } from "@virta/schema/errors";
import { eq, inArray } from "drizzle-orm";
import * as Y from "yjs";
import { DB } from "../db/db.module";
import { libraryState, type LibraryState } from "./library-diff";

/** A component of a published version with its template, css and js. */
export type VersionComponent = { component: Component; source: ComponentSource };

/** What a published version holds, as projects read it. */
export type VersionContent = {
  /** Components instances render with, by component id. */
  components: ReadonlyMap<string, VersionComponent>;
  /** The token set of the version, as stored (validated by the readers). */
  tokens: unknown;
  /** The version's comparable state (`libraryState`), for update diffs. */
  state: LibraryState;
};

/** Versions kept in memory: each is a few checkpoints decoded once. */
const CACHE_SIZE = 64;

const EMPTY_SOURCE: ComponentSource = { template: "", css: "", js: "" };

/**
 * The content of published library versions (07 · Global library, M5-12), read from the version's
 * checkpoints (the library document and each component source, `library_version_sources`) and
 * kept per version id: a version never changes once published, so its decoded content is shared
 * by every project pinned to it and only the versions asked for are ever loaded.
 */
@Injectable()
export class LibraryContentService {
  private readonly cache = new Map<string, Promise<VersionContent>>();

  constructor(@Inject(DB) private readonly db: Db) {}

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

  private async load(versionId: string): Promise<VersionContent> {
    const [version] = await this.db
      .select({ checkpointId: libraryVersions.docCheckpointId })
      .from(libraryVersions)
      .where(eq(libraryVersions.id, versionId));
    if (!version) throw new NotFoundError("Library version not found");
    const sources = await this.db
      .select({
        componentId: libraryVersionSources.componentId,
        checkpointId: libraryVersionSources.docCheckpointId,
      })
      .from(libraryVersionSources)
      .where(eq(libraryVersionSources.versionId, versionId));
    const checkpoints = await this.db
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
      components.set(component.id, {
        component,
        source: contents.get(component.id) ?? EMPTY_SOURCE,
      });
    }
    const content = {
      components,
      tokens: project.tokens.toJSON(),
      state: libraryState(root, contents),
    };
    root.destroy();
    return content;
  }
}
