import { Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { can, createPageSourceDoc, pageSourceToJSON } from "@virta/schema";
import {
  applyStoredDoc,
  docCheckpoints,
  docs,
  loadDocState,
  type Db,
  type StoredDoc,
} from "@virta/schema/db";
import { ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { DocFlushService } from "../collab/doc-flush.service";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import type { Tx } from "../workspaces/access";

export type PageSourceDto = {
  /** `docs.id` of the page's source subdocument; the client stores it as `Page.sourceDocId`. */
  sourceDocId: string;
};

/**
 * State of a fresh source document holding the same html, css, js and managedCss as the stored
 * one. Text is copied verbatim, so every `data-vid` is preserved (04 · vid); the edit history of
 * the source is not carried over.
 */
export function forkPageSourceState(stored: Pick<StoredDoc, "checkpoint" | "updates">): Uint8Array {
  const source = new Y.Doc();
  applyStoredDoc(source, stored);
  const fork = createPageSourceDoc(pageSourceToJSON(source), "system");
  return Y.encodeStateAsUpdate(fork);
}

/**
 * Page source subdocuments (`docs` rows of kind `page` under the project root document). The page
 * entry in the project document is written by the client once the subdocument exists, so a failed
 * client write leaves at most an unreferenced subdocument, never a page without sources.
 */
@Injectable()
export class PagesService {
  private readonly logger = new Logger(PagesService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(DocFlushService) private readonly docFlush: DocFlushService,
  ) {}

  /** Creates an empty page source subdocument with its initial checkpoint. */
  async create(projectId: string, userId: string): Promise<PageSourceDto> {
    return this.db.transaction(async (tx) => {
      const rootDocId = await this.editableRoot(tx, projectId, userId);
      const state = Y.encodeStateAsUpdate(createPageSourceDoc({}, "system"));
      return { sourceDocId: await insertPageDoc(tx, projectId, rootDocId, state) };
    });
  }

  /**
   * Creates a page source subdocument copying an existing one of the same project. The collab
   * servers buffer edits before persisting them, so they are first asked to persist the source's
   * buffered updates; the copy is then read from Postgres and includes every edit they applied.
   * When no collab server holds the document, the persisted state is already current.
   *
   * When the collab servers do not confirm the flush (timeout, failed write, Redis error) the
   * duplicate fails with a retryable 503 instead of silently copying a stale state: a page copy
   * missing the latest edits would look complete to the user.
   */
  async duplicate(projectId: string, sourceDocId: string, userId: string): Promise<PageSourceDto> {
    // Serialize the source read and insertion with whole-project instance replacement.
    return this.db.transaction(async (tx) => {
      const rootDocId = await this.editableRoot(tx, projectId, userId);
      const [source] = await tx
        .select({ id: docs.id })
        .from(docs)
        .where(
          and(
            eq(docs.id, sourceDocId),
            eq(docs.kind, "page"),
            eq(docs.ownerId, projectId),
            eq(docs.parentDocId, rootDocId),
          ),
        );
      if (!source) throw new NotFoundError("Page source not found in this project");
      try {
        await this.docFlush.flush(source.id);
      } catch (error) {
        this.logger.warn(
          `Duplicating page source ${source.id} refused, its live state is unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
        throw new ServiceUnavailableException("Live page state unavailable, retry");
      }
      const stored = await loadDocState(tx, source.id);
      if (!stored) throw new NotFoundError("Page source not found in this project");
      const state = forkPageSourceState(stored);
      return { sourceDocId: await insertPageDoc(tx, projectId, rootDocId, state) };
    });
  }

  /** Root document id of a project the caller may edit; `forbidden` otherwise. */
  private async editableRoot(
    executor: Pick<Db, "select">,
    projectId: string,
    userId: string,
  ): Promise<string> {
    const { role, rootDocId } = await this.projects.resolve(executor, projectId, userId, true);
    if (!can(role, "editProject")) throw new ForbiddenError("Edit rights on the project required");
    return rootDocId;
  }
}

async function insertPageDoc(
  tx: Tx,
  projectId: string,
  rootDocId: string,
  state: Uint8Array,
): Promise<string> {
  const [doc] = await tx
    .insert(docs)
    .values({ kind: "page", ownerId: projectId, parentDocId: rootDocId })
    .returning({ id: docs.id });
  if (!doc) throw new Error("Page doc insert returned no row");
  await tx
    .insert(docCheckpoints)
    .values({ docId: doc.id, state: Buffer.from(state), uptoUpdateId: 0n });
  return doc.id;
}
