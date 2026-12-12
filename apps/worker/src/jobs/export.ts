import { runExport, type ExportOptions, type ExportResources } from "@virta/export";
import { exportJobs, type Db } from "@virta/schema/db";
import { ProjectVersions } from "@virta/schema/db/project-versions";
import { ConflictError, NotFoundError } from "@virta/schema/errors";
import { and, eq } from "drizzle-orm";

import { compileTailwind } from "../lib/tailwind-server";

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
