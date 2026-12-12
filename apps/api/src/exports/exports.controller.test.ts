import { randomUUID } from "node:crypto";
import { exportRequest } from "@virta/schema/queues";
import { expect, it, vi } from "vitest";
import { ExportService } from "./export.service";
import { ExportsController } from "./exports.controller";
import type { AuditService } from "../audit/audit.service";
import type { RateLimiter } from "../auth/rate-limiter";
import type { DocFlushService } from "../collab/doc-flush.service";
import type { Config } from "../config/config";
import type { ProjectsService } from "../projects/projects.service";
import type { Db } from "@virta/schema/db";
import type { ObjectStorage } from "@virta/schema/storage";
import type { Redis } from "ioredis";

const projectId = randomUUID(),
  user = randomUUID(),
  jobId = randomUUID(),
  workspaceId = randomUUID();
function setup(role: string, resultRef = "") {
  const presignGet = vi.fn().mockResolvedValue("https://example.test/download");
  const db = {
    select: () => ({ from: () => ({ where: () => [{ status: "succeeded", resultRef }] }) }),
  };
  const service = new ExportService(
    db as unknown as Db,
    {
      resolve: vi.fn().mockResolvedValue({ role, project: { workspaceId } }),
    } as unknown as ProjectsService,
    {} as Redis,
    {} as RateLimiter,
    {} as AuditService,
    {} as DocFlushService,
    {} as Config,
  );
  const controller = new ExportsController(
    db as unknown as Db,
    service,
    {} as RateLimiter,
    { presignGet } as unknown as ObjectStorage,
    {} as DocFlushService,
    {} as Config,
  );
  return { controller, presignGet };
}
it.each(["guest-comment", "guest-view"])("denies %s before capture or signing", async (role) => {
  const { controller, presignGet } = setup(role);
  const payload = exportRequest.parse({ profile: "vite", target: "download" });
  await expect(controller.create(projectId, user, payload)).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(controller.status(projectId, jobId, user)).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(controller.options(projectId, user)).rejects.toMatchObject({ code: "forbidden" });
  expect(presignGet).not.toHaveBeenCalled();
});
it("only signs this project's expected ZIP and never returns the storage key", async () => {
  const key = `exports/${workspaceId}/${projectId}/${jobId}.zip`;
  const { controller, presignGet } = setup("viewer", key);
  const result = await controller.status(projectId, jobId, user);
  expect(presignGet).toHaveBeenCalledWith(key, 300);
  expect(result.url).toBe("https://example.test/download");
  expect(result).not.toHaveProperty("resultRef");
  const other = setup("guest-edit", "other.zip");
  expect((await other.controller.status(projectId, jobId, user)).url).toBeNull();
  expect(other.presignGet).not.toHaveBeenCalled();
});
it("rejects arbitrary public destinations and unsupported targets", () => {
  const input = { profile: "agent", target: "download" };
  expect(
    exportRequest.safeParse({ ...input, options: { baseUrl: "https://example.test/" } }).success,
  ).toBe(false);
  expect(exportRequest.safeParse({ ...input, target: "git" }).success).toBe(false);
});
