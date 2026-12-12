import { ProjectVersions } from "@virta/schema/db/project-versions";
import { afterEach, expect, it, vi } from "vitest";
import { VersionsService } from "./versions.service";
import type { AuditService } from "../audit/audit.service";
import type { RateLimiter } from "../auth/rate-limiter";
import type { DocFlushService } from "../collab/doc-flush.service";
import type { ProjectsService } from "../projects/projects.service";
import type { Db } from "@virta/schema/db";

afterEach(() => vi.restoreAllMocks());
it("publishes the project, version and actor only after named capture succeeds", async () => {
  const service = new VersionsService(
    {} as Db,
    {
      resolve: vi.fn().mockResolvedValue({ role: "editor", project: { workspaceId: "w" } }),
    } as unknown as ProjectsService,
    {} as AuditService,
    { hit: vi.fn() } as unknown as RateLimiter,
    {} as DocFlushService,
  );
  const listener = vi.fn();
  service.namedVersionCreated.subscribe(listener);
  vi.spyOn(ProjectVersions.prototype, "captureProjectVersion")
    .mockRejectedValueOnce(new Error("storage"))
    .mockResolvedValueOnce({
      id: "v",
      projectId: "p",
      kind: "named",
      name: "Draft",
      description: null,
      createdAt: new Date(),
      createdBy: "u",
      checkpointId: "cp",
    });
  await expect(service.create("p", "u", { name: "Draft" })).rejects.toThrow("storage");
  expect(listener).not.toHaveBeenCalled();
  await service.create("p", "u", { name: "Draft" });
  expect(listener).toHaveBeenCalledExactlyOnceWith({
    projectId: "p",
    versionId: "v",
    actorId: "u",
    name: "Draft",
    actorKind: "user",
  });
});

it("limits state reads by user and rejects oversized checkpoint sets before comparing", async () => {
  const hit = vi.fn();
  const service = new VersionsService(
    {} as Db,
    { resolve: vi.fn().mockResolvedValue({ role: "viewer" }) } as unknown as ProjectsService,
    {} as AuditService,
    { hit } as unknown as RateLimiter,
    {} as DocFlushService,
  );
  const load = vi.spyOn(ProjectVersions.prototype, "loadProjectVersion").mockResolvedValue(null);
  await expect(service.state("p", "v", "u")).rejects.toMatchObject({ status: 413 });
  expect(hit).toHaveBeenCalledWith({ key: "version-state:u", limit: 30, windowSeconds: 60 });
  expect(load).toHaveBeenCalledWith("p", "v", 24 * 1024 * 1024);
  hit.mockRejectedValueOnce(new Error("limited"));
  await expect(service.state("p", "v", "u")).rejects.toThrow("limited");
  expect(load).toHaveBeenCalledTimes(1);
});
