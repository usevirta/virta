import { Inject, Injectable } from "@nestjs/common";
import {
  can,
  componentSourceDocId,
  createComponentSourceDoc,
  type ComponentId,
} from "@virta/schema";
import { docCheckpoints, docs, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError } from "@virta/schema/errors";
import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";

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
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
  ) {}

  /**
   * The source subdocument of component `componentId`, created empty with its initial checkpoint
   * when it does not exist yet; asking again returns the same one.
   */
  async create(
    projectId: string,
    componentId: ComponentId,
    userId: string,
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
        const state = Y.encodeStateAsUpdate(createComponentSourceDoc({}, "system"));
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
}
