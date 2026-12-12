import { createHash } from "node:crypto";
import { Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import {
  can,
  ComponentId,
  readComponent,
  componentSourceDoc,
  componentSourceDocId,
  countAllInstances,
  countProjectInstances,
  createComponentSourceDoc,
  IncompleteInstanceCountError,
  pageSourceDoc,
  projectDoc,
  projectInstanceSources,
  readInstanceSources,
  type ComponentSource,
  type SourceReader,
} from "@virta/schema";
import { applyStoredDoc, docCheckpoints, docs, loadDocState, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { collectVidElements } from "@virta/schema/vid";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { DocFlushService } from "../collab/doc-flush.service";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";

/** Instances of each component of a project, by component id, and the state they were counted at. */
export type InstanceCountsDto = { etag: string; counts: Record<string, number> };

/** Projects whose last batch count is kept, to answer again without parsing when nothing changed. */
const COUNT_CACHE_SIZE = 200;

export type ComponentSourceDto = {
  /** `docs.id` of the component's source subdocument (`componentSourceDocId`). */
  sourceDocId: string;
};

/**
 * Component source subdocuments (`docs` rows of kind `component` under the project root
 * document) holding a master's template, css and js (07 · Component). The row id derives from the
 * project root document id and the component id (`componentSourceDocId`), so the binding of a
 * master to its source is owned by the server: the client picks the component id, asks for its
 * source here, then writes the component entry in the project library. A failed client write
 * leaves at most an unreferenced subdocument, never a component without sources, and a component
 * created again with the same id finds its source back. The collab server opens the subdocument
 * writable only for the holder of its lock (keyed by this id, `POST /projects/:id/locks/:docId`).
 */
@Injectable()
export class ComponentsService {
  private readonly logger = new Logger(ComponentsService.name);
  /** Last batch count per project, keyed by the state of every document it read (its etag). */
  private readonly countCache = new Map<string, InstanceCountsDto>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(DocFlushService) private readonly docFlush: DocFlushService,
  ) {}

  /**
   * The source subdocument of component `componentId`, created with its initial checkpoint (empty,
   * or holding `source`) when it does not exist yet; asking again returns the same one, as it is.
   */
  async create(
    projectId: string,
    componentId: ComponentId,
    userId: string,
    source: ComponentSource = { template: "", css: "", js: "" },
  ): Promise<ComponentSourceDto> {
    return this.db.transaction(async (tx) => {
      const { role, rootDocId } = await this.projects.resolve(tx, projectId, userId);
      if (!can(role, "editProject"))
        throw new ForbiddenError("Edit rights on the project required");
      const id = componentSourceDocId(rootDocId, componentId);
      const [inserted] = await tx
        .insert(docs)
        .values({ id, kind: "component", ownerId: projectId, parentDocId: rootDocId })
        .onConflictDoNothing({ target: docs.id })
        .returning({ id: docs.id });
      if (inserted) {
        const state = Y.encodeStateAsUpdate(createComponentSourceDoc(source, "system"));
        await tx
          .insert(docCheckpoints)
          .values({ docId: id, state: Buffer.from(state), uptoUpdateId: 0n });
        return { sourceDocId: id };
      }
      const [existing] = await tx
        .select({ kind: docs.kind, ownerId: docs.ownerId, parentDocId: docs.parentDocId })
        .from(docs)
        .where(eq(docs.id, id));
      if (
        existing?.kind !== "component" ||
        existing.ownerId !== projectId ||
        existing.parentDocId !== rootDocId
      ) {
        throw new ConflictError("Another document holds this component source id");
      }
      return { sourceDocId: id };
    });
  }

  /** Navigable page instances. Counts also cover templates and slot defaults. */
  async locations(projectId: string, componentId: ComponentId, userId: string) {
    const { rootDocId } = await this.projects.resolve(this.db, projectId, userId);
    const root = projectDoc(await this.readLive(rootDocId));
    const master = readComponent(root, componentId);
    if (!master) throw new NotFoundError("Component not found");
    try {
      const { sources } = projectInstanceSources(root, rootDocId);
      const texts = await readInstanceSources(
        sources.filter((s) => s.kind === "page"),
        this.sourceReader(projectId, rootDocId),
      );
      return root.pages.ids().flatMap((pageId) => {
        const html = texts.get(root.pages.get(pageId)?.sourceDocId ?? "") ?? "";
        return collectVidElements(html).flatMap((el) =>
          el.tagName === master.tag && el.attribute?.value
            ? [{ pageId, vid: el.attribute.value }]
            : [],
        );
      });
    } catch (error) {
      if (error instanceof IncompleteInstanceCountError) throw new ConflictError(error.message);
      throw error;
    }
  }

  /**
   * Every instance of a component of the project, counted before it is deleted or renamed: in the
   * html of every page and in the template and slot defaults of every other component, whether or
   * not anyone has them open (`countProjectInstances`, which reads each document once and a few at
   * a time). Each document is read after the collab servers persisted their buffered edits, so the
   * count includes every applied edit. A source that cannot be read that way fails the count
   * (retryable 503); one that cannot be established (a page without a source id, a source that is
   * not a document of this project) fails it too (409), rather than undercounting.
   */
  async instances(
    projectId: string,
    componentId: string,
    userId: string,
  ): Promise<{ instances: number }> {
    const { rootDocId } = await this.projects.resolve(this.db, projectId, userId);
    const id = ComponentId.safeParse(componentId);
    const project = projectDoc(await this.readLive(rootDocId));
    if (!id.success || !project.library.record("components")?.has(id.data)) {
      throw new NotFoundError("Component not found in this project");
    }
    const readSource = this.sourceReader(projectId, rootDocId);
    try {
      return { instances: await countProjectInstances(project, rootDocId, id.data, readSource) };
    } catch (error) {
      if (!(error instanceof IncompleteInstanceCountError)) throw error;
      throw new ConflictError(`Instances cannot be counted: ${error.message}`);
    }
  }

  /**
   * Instances of every component of the project in one pass (`countAllInstances`): each page and
   * component source is read once, a few at a time, like a single count. The result is tagged with
   * an etag hashed from the content counted (every text read, every component's tag, source and
   * slot defaults); when it matches the last count of the project, that count is returned without
   * parsing the sources again. Fails like `instances`
   * (409 when a source cannot be established, 503 when one cannot be read live).
   */
  async instanceCounts(projectId: string, userId: string): Promise<InstanceCountsDto> {
    const { rootDocId } = await this.projects.resolve(this.db, projectId, userId);
    const root = await this.readLive(rootDocId);
    const readSource = this.sourceReader(projectId, rootDocId);
    try {
      const { sources, components } = projectInstanceSources(projectDoc(root), rootDocId);
      const texts = await readInstanceSources(sources, readSource);
      // The etag covers everything the counts derive from: each text read and each component's
      // tag, source and slot defaults. Content, not state vectors: a Yjs delete (an instance
      // removed) leaves the state vector as it was.
      const hash = createHash("sha256");
      for (const docId of [...texts.keys()].sort()) {
        hash.update(JSON.stringify([docId, texts.get(docId) ?? ""]));
      }
      hash.update(JSON.stringify(components));
      const etag = `"${hash.digest("base64url")}"`;
      const cached = this.countCache.get(projectId);
      if (cached?.etag === etag) return cached;
      const result = { etag, counts: countAllInstances(components, texts) };
      this.countCache.delete(projectId);
      this.countCache.set(projectId, result);
      if (this.countCache.size > COUNT_CACHE_SIZE) {
        const oldest = this.countCache.keys().next();
        if (!oldest.done) this.countCache.delete(oldest.value);
      }
      return result;
    } catch (error) {
      if (!(error instanceof IncompleteInstanceCountError)) throw error;
      throw new ConflictError(`Instances cannot be counted: ${error.message}`);
    }
  }

  /**
   * Instances of elements with one of `tags` in the project's pages, templates and slot defaults,
   * counted live like `instanceCounts` (the tags of linked library components, M5-12). Fails like
   * `instances`.
   */
  async tagInstances(
    projectId: string,
    rootDocId: string,
    tags: readonly string[],
  ): Promise<number> {
    if (tags.length === 0) return 0;
    const root = await this.readLive(rootDocId);
    try {
      const { sources, components } = projectInstanceSources(projectDoc(root), rootDocId);
      const texts = await readInstanceSources(sources, this.sourceReader(projectId, rootDocId));
      for (const component of components) {
        component.defaults.forEach((html, index) =>
          texts.set(`${component.docId}:slot:${index}`, html),
        );
      }
      const counts = countAllInstances(
        [...new Set(tags)].map((tag) => ({ id: tag as ComponentId, tag, docId: "", defaults: [] })),
        texts,
      );
      return Object.values(counts).reduce((total, count) => total + count, 0);
    } catch (error) {
      if (!(error instanceof IncompleteInstanceCountError)) throw error;
      throw new ConflictError(`Instances cannot be counted: ${error.message}`);
    }
  }

  /**
   * Reads the text a count looks into (page html, component template) from a source of this
   * project, live; null for a document that is not one of its sources.
   */
  private sourceReader(projectId: string, rootDocId: string): SourceReader {
    return async ({ kind, docId }) => {
      // Only sources of this project count; anything else a client wrote is not one of them.
      const [row] = await this.db
        .select({ id: docs.id })
        .from(docs)
        .where(
          and(
            eq(docs.id, docId),
            eq(docs.kind, kind),
            eq(docs.ownerId, projectId),
            eq(docs.parentDocId, rootDocId),
          ),
        );
      if (!row) return null;
      const source = await this.readLive(row.id);
      return kind === "page"
        ? pageSourceDoc(source).get("html")
        : componentSourceDoc(source).get("template");
    };
  }

  /** A document as persisted once the collab servers flushed it (see `DocFlushService`). */
  private async readLive(docId: string): Promise<Y.Doc> {
    try {
      await this.docFlush.flush(docId);
    } catch (error) {
      this.logger.warn(
        `Counting component instances refused, ${docId} is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException("Live document state unavailable, retry");
    }
    const stored = await loadDocState(this.db, docId);
    if (!stored) throw new NotFoundError("Document not found");
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    return doc;
  }
}
