import { Inject, Injectable } from "@nestjs/common";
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
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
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
   * Creates a page source subdocument copying an existing one of the same project. The copy is
   * read from persisted state: edits the collab server has not flushed yet are not included.
   */
  async duplicate(projectId: string, sourceDocId: string, userId: string): Promise<PageSourceDto> {
    const rootDocId = await this.editableRoot(this.db, projectId, userId);
    const [source] = await this.db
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
    const stored = source ? await loadDocState(this.db, source.id) : null;
    if (!stored) throw new NotFoundError("Page source not found in this project");
    const state = forkPageSourceState(stored);
    return this.db.transaction(async (tx) => ({
      sourceDocId: await insertPageDoc(tx, projectId, rootDocId, state),
    }));
  }

  /** Root document id of a project the caller may edit; `forbidden` otherwise. */
  private async editableRoot(
    executor: Pick<Db, "select">,
    projectId: string,
    userId: string,
  ): Promise<string> {
    const { role, rootDocId } = await this.projects.resolve(executor, projectId, userId);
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
