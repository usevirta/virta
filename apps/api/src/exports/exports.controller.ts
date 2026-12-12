import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { migrateDoc, projectDoc } from "@virta/schema";
import {
  applyStoredDoc,
  docCheckpoints,
  exportJobs,
  loadDocState,
  projectVersions,
  type Db,
} from "@virta/schema/db";
import { NotFoundError } from "@virta/schema/errors";
import { readBoards, readPageDatasets, readStartingPoints } from "@virta/schema/ops";
import { exportKey, exportRequest } from "@virta/schema/queues";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { RateLimiter } from "../auth/rate-limiter";
import { DocFlushService } from "../collab/doc-flush.service";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { STORAGE } from "../storage/storage.module";
import { ExportService } from "./export.service";
import type { ObjectStorage } from "@virta/schema/storage";

const uuid = new ZodValidationPipe(z.uuid());
const versionWhere = (projectId: string, id: string) =>
  and(eq(projectVersions.projectId, projectId), eq(projectVersions.id, id));

@Controller("projects/:id/exports")
export class ExportsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ExportService) private readonly service: ExportService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(STORAGE) private readonly storage: ObjectStorage,
    @Inject(DocFlushService) private readonly flush: DocFlushService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}
  @Get("options")
  @Header("Cache-Control", "private, no-store")
  async options(
    @Param("id", uuid) projectId: string,
    @CurrentUser() user: string,
    @Query("versionId", new ZodValidationPipe(z.uuid().optional())) versionId?: string,
  ) {
    const { rootDocId } = await this.service.access(projectId, user);
    await this.limiter.hit({ key: "export-options:" + user, limit: 60, windowSeconds: 60 });
    const doc = new Y.Doc();
    try {
      if (versionId) {
        const [root] = await this.db
          .select({ state: docCheckpoints.state })
          .from(projectVersions)
          .innerJoin(docCheckpoints, eq(docCheckpoints.id, projectVersions.checkpointId))
          .where(and(versionWhere(projectId, versionId), eq(docCheckpoints.docId, rootDocId)));
        if (!root) throw new NotFoundError();
        Y.applyUpdate(doc, root.state);
      } else {
        await this.flush.flush(rootDocId);
        const state = await loadDocState(this.db, rootDocId);
        if (!state) throw new NotFoundError();
        applyStoredDoc(doc, state);
      }
      migrateDoc(doc);
      const project = projectDoc(doc);
      return {
        publicAssets: Boolean(this.config.EXPORT_PUBLIC_BASE_URL),
        pages: project.pages.ids().map((id) => ({
          id,
          name: project.pages.at(id)?.get("name"),
          kind: project.pages.at(id)?.get("kind"),
          datasets: readPageDatasets(project, id).map((d) => d.name),
        })),
        starts: readBoards(project).flatMap((board) =>
          readStartingPoints(project, board.id).map((start) => ({
            boardId: board.id,
            startId: start.id,
            name: board.name + " / " + start.name,
          })),
        ),
      };
    } finally {
      doc.destroy();
    }
  }

  @Post()
  @HttpCode(202)
  async create(
    @Param("id", uuid) projectId: string,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(exportRequest)) body: z.infer<typeof exportRequest>,
  ) {
    return this.service.enqueue(projectId, user, body);
  }

  @Get(":jobId")
  @Header("Cache-Control", "private, no-store")
  async status(
    @Param("id", uuid) projectId: string,
    @Param("jobId", uuid) id: string,
    @CurrentUser() user: string,
  ) {
    return downloadStatus(this.db, this.service, this.storage, projectId, id, user);
  }
}

export async function downloadStatus(
  db: Db,
  service: ExportService,
  storage: ObjectStorage,
  projectId: string,
  id: string,
  user: string,
) {
  const { project } = await service.access(projectId, user);
  const [job] = await db
    .select()
    .from(exportJobs)
    .where(
      and(
        eq(exportJobs.projectId, projectId),
        eq(exportJobs.id, id),
        eq(exportJobs.target, "download"),
      ),
    );
  if (!job) throw new NotFoundError();
  const key = exportKey(project.workspaceId, projectId, id);
  const url =
    job.status === "succeeded" && job.resultRef === key ? await storage.presignGet(key, 300) : null;
  return { id, status: job.status, versionId: job.versionId, log: job.log, url };
}
