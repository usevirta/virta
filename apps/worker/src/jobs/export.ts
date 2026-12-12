import { ExportManifest, runExport, type ExportOptions, type ExportResources } from "@virta/export";
import { exportJobs, projects, type Db } from "@virta/schema/db";
import { ProjectVersions } from "@virta/schema/db/project-versions";
import { ConflictError, NotFoundError } from "@virta/schema/errors";
import { PublishedLibraries } from "@virta/schema/library-content";
import { exportKey, type ExportJobPayload } from "@virta/schema/queues";
import { publishedTokenSet } from "@virta/tokens";
import { and, eq, inArray } from "drizzle-orm";
import { compileTailwind } from "../lib/tailwind-server";
import { agentResources } from "./agent-export";
import { exportCatalog } from "./export-assets";
import { zipTree } from "./export-zip";
import { ExternalChanges, syncGit, type GitConfig } from "./git-sync";
import type { SigningKey } from "@virta/schema/signing";
import type { ObjectStorage } from "@virta/schema/storage";

const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

/** Read-only composition step. A thinned version must never fall back to live documents. */
export async function composeExportJob(
  db: Db,
  projectId: string,
  jobId: string,
  options: ExportOptions = {},
  resources: ExportResources = {},
) {
  const [job] = await db
    .select({ versionId: exportJobs.versionId })
    .from(exportJobs)
    .where(and(eq(exportJobs.id, jobId), eq(exportJobs.projectId, projectId)));
  if (!job) throw new NotFoundError("Export job not found");
  if (!job.versionId) throw new ConflictError("Export version unavailable");
  // Only capture needs a holder flush. Exports read immutable checkpoints.
  const versions = new ProjectVersions(db, async () => {});
  const version = await versions.loadProjectVersion(projectId, job.versionId, MAX_EXPORT_BYTES);
  if (version === null) {
    throw new ConflictError("Project version too large to export", { maxBytes: MAX_EXPORT_BYTES });
  }
  return runExport(
    { ...resources, ...version, versionId: job.versionId },
    options,
    compileTailwind,
  );
}

type ExportConfig = {
  git?: GitConfig;
  origin: string;
  signingKey: () => SigningKey;
  publicBase?: string | undefined;
};

export async function runExportJob(
  db: Db,
  storage: Pick<ObjectStorage, "get" | "put">,
  { projectId, jobId, options }: ExportJobPayload,
  config: ExportConfig,
) {
  // BullMQ may redeliver an interrupted job. Terminal results are immutable.
  const active = and(
    eq(exportJobs.id, jobId),
    eq(exportJobs.projectId, projectId),
    inArray(exportJobs.status, ["queued", "running"]),
  );
  const [job] = await db
    .update(exportJobs)
    .set({ status: "running", log: "queued\ncompose" })
    .where(active)
    .returning();
  if (!job) return;
  let stage = "compose";
  const logs = ["queued", stage];
  const advance = async (next: string) => {
    stage = next;
    logs.push(next);
    await db
      .update(exportJobs)
      .set({ log: logs.join("\n") })
      .where(active);
  };
  try {
    const [owner] = await db
      .select({ workspaceId: projects.workspaceId, projectId: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId));
    if (!owner) throw new NotFoundError();
    const { workspaceId } = owner;
    const linked = await new PublishedLibraries(db).linked(projectId);
    const { assetMode, ...settings } = options;
    const resources: ExportResources = {
      catalog: await exportCatalog(db, storage, projectId, workspaceId),
      libraryTokens: linked.map((library) => publishedTokenSet(library.tokens)),
      libraryComponents: linked.flatMap((library) => library.components),
    };
    if (assetMode === "public") {
      if (!config.publicBase) throw new ConflictError("Public assets unavailable");
      const prefix = workspaceId + "/" + projectId + "/";
      resources.destination = {
        baseUrl: config.publicBase.replace(/\/?$/, "/") + prefix,
        put: (path, bytes, mime) => storage.put("public/" + prefix + path, bytes, mime),
      };
    }
    if (job.profile === "agent") {
      Object.assign(
        resources,
        await agentResources(
          db,
          config.origin,
          config.signingKey(),
          owner,
          settings.includeComments === true,
        ),
      );
    }
    const { tree } = await composeExportJob(
      db,
      projectId,
      jobId,
      { ...settings, profile: job.profile },
      resources,
    );
    const manifest = ExportManifest.parse(JSON.parse(String(tree.get("virta.json"))));
    if (manifest.warnings?.length) logs.push("warnings");
    if (job.target === "git") {
      await advance("git");
      await syncGit(db, job, tree, config.git);
      return;
    }
    await advance("zip");
    const bytes = await zipTree(tree);
    await advance("upload");
    const resultRef = exportKey(workspaceId, projectId, jobId);
    await storage.put(resultRef, bytes, "application/zip");
    await db
      .update(exportJobs)
      .set({ status: "succeeded", resultRef, log: [...logs, "ready"].join("\n") })
      .where(active);
  } catch (error) {
    // Persist only stable, translatable diagnostics. SDK errors may contain private URLs.
    logs.push(error instanceof ExternalChanges ? "external_changes" : stage + "_failed");
    await db
      .update(exportJobs)
      .set({ status: "failed", log: logs.join("\n") })
      .where(active);
    if (job.target === "git") throw new ConflictError("Git sync failed");
    throw error;
  }
}
