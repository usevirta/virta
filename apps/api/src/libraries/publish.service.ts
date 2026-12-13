import { Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { usedComponentDefinitions } from "@virta/render/components";
import {
  componentSourceDocId,
  componentSourceToJSON,
  defaultLibraryChangelog,
  projectDoc,
  readComponents,
  type ComponentSource,
} from "@virta/schema";
import {
  applyStoredDoc,
  docCheckpoints,
  docs,
  libraries,
  libraryVersions,
  libraryVersionSources,
  loadDocState,
  users,
  type Db,
} from "@virta/schema/db";
import { ConflictError, NotFoundError } from "@virta/schema/errors";
import { and, desc, eq, inArray } from "drizzle-orm";
import * as Y from "yjs";
import { AuditService } from "../audit/audit.service";
import { DocFlushService } from "../collab/doc-flush.service";
import { DB } from "../db/db.module";
import { LibrariesService } from "./libraries.service";
import { LibraryContentService, versionComponentDto } from "./library-content";
import { diffLibrary, libraryState, type LibraryChange, type LibraryState } from "./library-diff";

export type LibraryVersionDto = {
  id: string;
  number: number;
  changelog: string;
  publishedAt: string;
  publishedBy: { id: string; name: string };
};

export type LibraryChangesDto = {
  /** Number of the latest published version the draft is compared to; null before any. */
  base: number | null;
  changes: LibraryChange[];
  /** Last published previews for entries no longer in the draft. */
  removed?: { components: ReturnType<typeof versionComponentDto>[]; tokens: unknown };
};

type Executor = Pick<Db, "select">;

/** A document cut: its merged state and the last update the state covers. */
type Cut = { state: Uint8Array; uptoUpdateId: bigint };

type CheckpointRef = { id: string; uptoUpdateId: bigint };

/** A published version: its state, and the checkpoints it references by document. */
type Published = {
  state: LibraryState;
  root: CheckpointRef;
  sources: ReadonlyMap<string, CheckpointRef>;
};

/** The draft as persisted, with the source subdocument of each of its components. */
type Draft = {
  root: Cut;
  sources: { componentId: string; cut: Cut }[];
  state: LibraryState;
};

/**
 * Publishing of workspace libraries (07 · Global library, M5-11). Publishing checkpoints the
 * draft (the library document and every component source) and records it as the next version;
 * the draft keeps changing afterwards and projects only ever read published versions.
 */
@Injectable()
export class PublishService {
  private readonly logger = new Logger(PublishService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LibrariesService) private readonly libraries: LibrariesService,
    @Inject(DocFlushService) private readonly docFlush: DocFlushService,
    @Inject(LibraryContentService) private readonly content: LibraryContentService,
  ) {}

  /** Published versions, newest first, for any member of the workspace. */
  async versions(libraryId: string, userId: string): Promise<LibraryVersionDto[]> {
    await this.libraries.resolve(this.db, libraryId, userId);
    const rows = await this.db
      .select({
        id: libraryVersions.id,
        number: libraryVersions.number,
        changelog: libraryVersions.changelog,
        publishedAt: libraryVersions.publishedAt,
        publisherId: libraryVersions.publishedBy,
        publisherName: users.name,
      })
      .from(libraryVersions)
      .innerJoin(users, eq(users.id, libraryVersions.publishedBy))
      .where(eq(libraryVersions.libraryId, libraryId))
      .orderBy(desc(libraryVersions.number));
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      changelog: row.changelog,
      publishedAt: row.publishedAt.toISOString(),
      publishedBy: { id: row.publisherId, name: row.publisherName },
    }));
  }

  /** Compare immutable checkpoints only on expansion. Both versions must belong to this library. */
  async versionChanges(
    libraryId: string,
    versionId: string,
    userId: string,
  ): Promise<LibraryChangesDto> {
    await this.libraries.resolve(this.db, libraryId, userId);
    const [version] = await this.db
      .select({ number: libraryVersions.number })
      .from(libraryVersions)
      .where(and(eq(libraryVersions.libraryId, libraryId), eq(libraryVersions.id, versionId)));
    if (!version) throw new NotFoundError("Library version not found");
    const [previous] = await this.db
      .select({ id: libraryVersions.id, number: libraryVersions.number })
      .from(libraryVersions)
      .where(
        and(
          eq(libraryVersions.libraryId, libraryId),
          eq(libraryVersions.number, version.number - 1),
        ),
      );
    const [before, after] = await Promise.all([
      previous ? this.content.content(previous.id) : null,
      this.content.content(versionId),
    ]);
    return {
      base: previous?.number ?? null,
      changes: diffLibrary(before?.state ?? null, after.state),
    };
  }

  /** Components and tokens of the draft added, changed or removed since the latest version. */
  async changes(
    libraryId: string,
    userId: string,
    previewRemoved = false,
  ): Promise<LibraryChangesDto> {
    const { library } = await this.libraries.resolve(this.db, libraryId, userId);
    const draft = await this.readDraft(library.id, library.docId);
    const latest = await this.latest(this.db, libraryId);
    const before = latest ? await this.content.content(latest.id) : null;
    const changes = diffLibrary(before?.state ?? null, draft.state);
    const result = { base: latest?.number ?? null, changes };
    // Removed entries no longer have a live document to preview.
    if (!previewRemoved || !before || !changes.some((entry) => entry.change === "removed"))
      return result;
    const tags = changes.flatMap((entry) =>
      entry.kind === "component" && entry.change === "removed" ? [entry.tag] : [],
    );
    // Include nested masters a removed component still needs, at the same publication.
    const components = tags.length
      ? usedComponentDefinitions(Array.from(before.components.values(), versionComponentDto), tags)
      : [];
    return { ...result, removed: { components, tokens: before.tokens } };
  }

  /**
   * Publishes the draft as the next version: checkpoints of the library document and of every
   * component source, a `library_versions` row numbered one past the latest, and an audit entry.
   * The library row is locked first and the draft is read while the lock is held, so concurrent
   * publishes run one after the other: each reads the draft after the previous one committed, gets
   * the next number (the unique key on the number backs it up) and never publishes a draft older
   * than the latest version. A draft equal to the latest version is a `conflict`: there is nothing
   * to publish. A document unchanged since the latest version (same last update) reuses its
   * checkpoint. The library document and its sources are each read at their own instant, so an
   * edit made while publishing lands on either side, per document.
   */
  async publish(
    libraryId: string,
    userId: string,
    notes: string | undefined,
    actorKind: "agent" | "user" = "user",
  ): Promise<LibraryVersionDto & { changes: LibraryChange[] }> {
    await this.libraries.resolveForEdit(this.db, libraryId, userId);
    return this.db.transaction(async (tx) => {
      const { library } = await this.libraries.resolveForEdit(tx, libraryId, userId);
      const [locked] = await tx
        .select({ id: libraries.id })
        .from(libraries)
        .where(eq(libraries.id, libraryId))
        .for("update");
      if (!locked) throw new NotFoundError("Library not found");
      // Read on other connections while this transaction holds the lock.
      const draft = await this.readDraft(library.id, library.docId);
      const latest = await this.latest(tx, libraryId);
      const before = latest ? await this.published(tx, latest) : null;
      const changes = diffLibrary(before?.state ?? null, draft.state);
      if (changes.length === 0) throw new ConflictError("The draft has no changes to publish");

      const changelog = notes ?? defaultLibraryChangelog(changes).trim();
      const checkpointOf = async (docId: string, cut: Cut, previous: CheckpointRef | undefined) => {
        if (previous && previous.uptoUpdateId === cut.uptoUpdateId) return previous.id;
        const [row] = await tx
          .insert(docCheckpoints)
          .values({ docId, state: Buffer.from(cut.state), uptoUpdateId: cut.uptoUpdateId })
          .returning({ id: docCheckpoints.id });
        if (!row) throw new Error("Checkpoint insert returned no row");
        return row.id;
      };
      const checkpointId = await checkpointOf(library.docId, draft.root, before?.root);
      const number = (latest?.number ?? 0) + 1;
      const [version] = await tx
        .insert(libraryVersions)
        .values({
          libraryId,
          number,
          changelog,
          publishedBy: userId,
          docCheckpointId: checkpointId,
        })
        .returning();
      if (!version) throw new Error("Library version insert returned no row");
      for (const source of draft.sources) {
        await tx.insert(libraryVersionSources).values({
          versionId: version.id,
          componentId: source.componentId,
          docCheckpointId: await checkpointOf(
            componentSourceDocId(library.docId, source.componentId),
            source.cut,
            before?.sources.get(source.componentId),
          ),
        });
      }
      const [publisher] = await tx
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, userId));
      const count = (change: LibraryChange["change"]) =>
        changes.filter((entry) => entry.change === change).length;
      await this.audit.record(
        {
          workspaceId: library.workspaceId,
          actorId: userId,
          actorKind,
          action: "library.publish",
          target: libraryId,
          meta: {
            version: number,
            versionId: version.id,
            added: count("added"),
            changed: count("changed"),
            removed: count("removed"),
          },
        },
        tx,
      );
      return {
        id: version.id,
        number,
        changelog,
        publishedAt: version.publishedAt.toISOString(),
        publishedBy: { id: userId, name: publisher?.name ?? "" },
        changes,
      };
    });
  }

  private async latest(executor: Executor, libraryId: string) {
    const [row] = await executor
      .select({
        id: libraryVersions.id,
        number: libraryVersions.number,
        docCheckpointId: libraryVersions.docCheckpointId,
      })
      .from(libraryVersions)
      .where(eq(libraryVersions.libraryId, libraryId))
      .orderBy(desc(libraryVersions.number))
      .limit(1);
    return row ?? null;
  }

  /**
   * The library as published in a version: its state for the diff, and the checkpoints of the
   * library document and of each component source, to reuse those that did not change.
   */
  private async published(
    executor: Executor,
    version: { id: string; docCheckpointId: string },
  ): Promise<Published> {
    const rows = await executor
      .select({
        componentId: libraryVersionSources.componentId,
        checkpointId: libraryVersionSources.docCheckpointId,
      })
      .from(libraryVersionSources)
      .where(eq(libraryVersionSources.versionId, version.id));
    const checkpoints = await executor
      .select({
        id: docCheckpoints.id,
        state: docCheckpoints.state,
        uptoUpdateId: docCheckpoints.uptoUpdateId,
      })
      .from(docCheckpoints)
      .where(
        inArray(docCheckpoints.id, [
          version.docCheckpointId,
          ...rows.map((row) => row.checkpointId),
        ]),
      );
    const byId = new Map(checkpoints.map((row) => [row.id, row]));
    const root = byId.get(version.docCheckpointId);
    if (!root) throw new NotFoundError("Version checkpoint not found");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, root.state);
    const contents = new Map<string, ComponentSource>();
    const sources = new Map<string, CheckpointRef>();
    for (const row of rows) {
      const checkpoint = byId.get(row.checkpointId);
      if (!checkpoint) continue;
      const source = new Y.Doc();
      Y.applyUpdate(source, checkpoint.state);
      contents.set(row.componentId, componentSourceToJSON(source));
      sources.set(row.componentId, { id: checkpoint.id, uptoUpdateId: checkpoint.uptoUpdateId });
    }
    return {
      state: libraryState(doc, contents),
      root: { id: root.id, uptoUpdateId: root.uptoUpdateId },
      sources,
    };
  }

  /**
   * The draft once the collab servers persisted their buffered edits: the library document, then
   * the source of each of its components (a component without a source document has none yet).
   */
  private async readDraft(libraryId: string, docId: string): Promise<Draft> {
    const root = await this.readLive(docId);
    const ids = readComponents(projectDoc(root.doc)).map((component) => ({
      componentId: component.id,
      docId: componentSourceDocId(docId, component.id),
    }));
    const existing =
      ids.length === 0
        ? new Set<string>()
        : new Set(
            (
              await this.db
                .select({ id: docs.id })
                .from(docs)
                .where(
                  and(
                    eq(docs.ownerId, libraryId),
                    eq(docs.kind, "component"),
                    inArray(
                      docs.id,
                      ids.map((entry) => entry.docId),
                    ),
                  ),
                )
            ).map((row) => row.id),
          );
    const sources = await Promise.all(
      ids
        .filter((entry) => existing.has(entry.docId))
        .map(async (entry) => ({
          componentId: entry.componentId,
          ...(await this.readLive(entry.docId)),
        })),
    );
    return {
      root: root.cut,
      sources: sources.map(({ componentId, cut }) => ({ componentId, cut })),
      state: libraryState(
        root.doc,
        new Map(sources.map((source) => [source.componentId, componentSourceToJSON(source.doc)])),
      ),
    };
  }

  private async readLive(docId: string): Promise<{ doc: Y.Doc; cut: Cut }> {
    try {
      await this.docFlush.flush(docId);
    } catch (error) {
      this.logger.warn(
        `Reading the library draft refused, ${docId} is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException("Live document state unavailable, retry");
    }
    const stored = await loadDocState(this.db, docId);
    if (!stored) throw new NotFoundError("Document not found");
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    return {
      doc,
      cut: { state: Y.encodeStateAsUpdate(doc), uptoUpdateId: stored.lastUpdateId },
    };
  }
}
