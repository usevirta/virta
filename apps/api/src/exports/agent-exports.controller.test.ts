import { randomUUID } from "node:crypto";
import { Reflector } from "@nestjs/core";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host";
import { exportRequest } from "@virta/schema/queues";
import { expect, it, vi } from "vitest";
import { AgentSessionGuard } from "../agent-api/agent.guard";
import { SyncRequest } from "../git/sync.controller";
import { AgentExportsController } from "./agent-exports.controller";
import type { ExportService } from "./export.service";
import type { RateLimiter } from "../auth/rate-limiter";
import type { LiveAgentSession } from "@virta/schema/agent-sessions";
import type { Db } from "@virta/schema/db";
import type { ObjectStorage } from "@virta/schema/storage";

const live = vi.hoisted(() => vi.fn());
vi.mock("@virta/schema/agent-sessions", () => ({ findLiveAgentSession: live }));
const id = randomUUID(),
  userId = randomUUID(),
  projectId = randomUUID(),
  jobId = randomUUID();
const auth = "Bearer " + "x".repeat(43);
const actor: LiveAgentSession = {
  id,
  userId,
  projectId,
  workspaceId: randomUUID(),
  userName: "Owner",
  clientName: "Studio",
  role: "editor",
  projectRole: "editor",
  scopes: ["export", "git"],
};
function setup() {
  const where = vi.fn();
  const db = { select: () => ({ from: () => ({ where }) }) };
  const service = {
    enqueue: vi.fn().mockResolvedValue({ id: jobId }),
    access: vi.fn().mockResolvedValue({ role: "editor" }),
  };
  const controller = new AgentExportsController(
    db as unknown as Db,
    service as unknown as ExportService,
    {} as ObjectStorage,
    { hit: vi.fn() } as unknown as RateLimiter,
  );
  const guard = new AgentSessionGuard(db as unknown as Db, new Reflector());
  async function authorize(method: keyof AgentExportsController) {
    const req = {
      params: { sessionId: id },
      headers: { authorization: auth },
      agentSession: undefined as LiveAgentSession | undefined,
    };
    const handler: unknown = Object.getOwnPropertyDescriptor(
      AgentExportsController.prototype,
      method,
    )?.value;
    if (typeof handler !== "function") throw new Error("Missing route handler");
    await guard.canActivate(new ExecutionContextHost([req], AgentExportsController, handler));
    if (!req.agentSession) throw new Error("Missing session");
    return req.agentSession;
  }
  return { where, controller, service, authorize };
}
it("allows a viewer to export and poll with only the export grant, then rejects a revoked grant", async () => {
  const { controller, service, authorize, where } = setup();
  live.mockResolvedValue({ ...actor, projectRole: "viewer", scopes: ["export"] });
  service.access.mockResolvedValue({ role: "viewer", project: { workspaceId: actor.workspaceId } });
  const input = exportRequest.parse({ profile: "static", target: "download" });
  await controller.run(await authorize("run"), input);
  expect(service.enqueue).toHaveBeenCalledWith(projectId, userId, input, "agent");
  where.mockResolvedValueOnce([{ status: "running" }]);
  await expect(controller.status(await authorize("status"), { jobId })).resolves.toMatchObject({
    status: "running",
  });
  live.mockResolvedValue({ ...actor, scopes: ["write"] });
  await expect(authorize("status")).rejects.toMatchObject({ code: "forbidden" });
});

it.each(["run", "status", "push", "gitStatus"] as const)(
  "requires the matching scope and live role for %s",
  async (method) => {
    const { authorize } = setup();
    const git = method === "push" || method === "gitStatus";
    live.mockResolvedValue({ ...actor, projectRole: git ? "viewer" : "guest-comment" });
    await expect(authorize(method)).rejects.toMatchObject({ code: "forbidden" });
    live.mockResolvedValue({ ...actor, scopes: ["write", git ? "export" : "git"] });
    await expect(authorize(method)).rejects.toMatchObject({ code: "forbidden" });
  },
);
it("binds dispatch to the session owner and keeps foreign Git results private", async () => {
  const { controller, where, service, authorize } = setup();
  live.mockResolvedValue(actor);
  const input = exportRequest.parse({ profile: "agent", target: "download" });
  await controller.run(await authorize("run"), input);
  expect(service.enqueue).toHaveBeenCalledWith(projectId, userId, input, "agent");
  where.mockResolvedValueOnce([
    {
      id: randomUUID(),
      installationRef: "12",
      repo: "org/site",
      branch: "main",
      exportProfile: "static",
      pathPrefix: "dist",
    },
  ]);
  await controller.push(await authorize("push"), SyncRequest.parse({ message: "Publish" }));
  expect(service.enqueue.mock.calls[1]).toMatchObject([
    projectId,
    userId,
    { target: "git", gitSync: { actorId: userId, message: "Publish" } },
    "agent",
  ]);
  const poll = async () => controller.gitStatus(await authorize("gitStatus"), { jobId });
  where.mockResolvedValueOnce([{ gitSync: { actorId: randomUUID() } }]);
  await expect(poll()).rejects.toMatchObject({ code: "not_found" });
  where.mockResolvedValueOnce([
    { gitSync: { actorId: userId }, status: "failed", log: "queued\nexternal_changes" },
  ]);
  await expect(poll()).rejects.toMatchObject({
    code: "conflict",
    details: { reason: "external_changes", proposePullRequest: true },
  });
});

it.each(["push", "gitStatus"] as const)(
  "requires both grants and rejects guest editors for %s",
  async (method) => {
    const { authorize } = setup();
    for (const scopes of [["git"], ["export"]]) {
      live.mockResolvedValue({ ...actor, scopes });
      await expect(authorize(method)).rejects.toMatchObject({ code: "forbidden" });
    }
    live.mockResolvedValue({ ...actor, projectRole: "guest-edit" });
    await expect(authorize(method)).rejects.toMatchObject({ code: "forbidden" });
  },
);
