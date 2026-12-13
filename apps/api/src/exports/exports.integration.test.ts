import "reflect-metadata";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createBearerAuthenticate } from "@virta/mcp/auth";
import { registerExport } from "@virta/mcp/export";
import { registerGit } from "@virta/mcp/git";
import { ToolRegistry, type ToolRegistryOptions } from "@virta/mcp/tools";
import { agentInputs } from "@virta/schema";
import {
  auditLog,
  createDb,
  docCheckpoints,
  docs,
  exportJobs,
  gitConnections,
  migrateDb,
  projectGuests,
  projects,
  users,
  workspaceMembers,
  workspaces,
} from "@virta/schema/db";
import { projectWith } from "@virta/schema/ops/test-utils";
import { exportJobPayload, exportRequest, QUEUE_NAMES } from "@virta/schema/queues";
import { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { z } from "zod";
import { AgentGitController } from "../agent-api/git.controller";
import { AuditService } from "../audit/audit.service";
import { RateLimiter } from "../auth/rate-limiter";
import { toErrorResponse } from "../common/errors";
import { AutoSyncListener } from "../git/auto-sync.listener";
import { ConnectionsController, GitConnections } from "../git/connections.controller";
import { seal } from "../git/crypto";
import { grantKey } from "../git/github-app";
import { SyncController, SyncRequest } from "../git/sync.controller";
import { ProjectsService } from "../projects/projects.service";
import { VersionsService } from "../versions/versions.service";
import { AgentExportsController } from "./agent-exports.controller";
import { ExportService } from "./export.service";
import { ExportsController } from "./exports.controller";
import type { AccessEventsService } from "../access/access-events.service";
import type { DocFlushService } from "../collab/doc-flush.service";
import type { Config } from "../config/config";
import type { GitImportsService } from "../imports/git-imports.service";
import type { LiveAgentSession } from "@virta/schema/agent-sessions";
import type { McpCredential } from "@virta/schema/oauth";
import type { ObjectStorage } from "@virta/schema/storage";
import type { IncomingMessage } from "node:http";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const url = new URL(process.env["DATABASE_URL"]!);
const admin = createDb(url.href);
const name = "virta_test_" + randomUUID().replaceAll("-", "");
url.pathname = "/" + name;
const db = createDb(url.href);
const redisUrl = new URL(process.env["REDIS_URL"]!);
redisUrl.pathname = "/13";
const redis = new Redis(redisUrl.href);
const queue = new Queue(QUEUE_NAMES.export, { connection: redis });
const audit = new AuditService(db);
const flush = { flush: () => Promise.resolve() } as unknown as DocFlushService;
const service = new ExportService(
  db,
  new ProjectsService(db, audit, {} as AccessEventsService),
  redis,
  new RateLimiter(redis),
  audit,
  flush,
  {} as Config,
);
const controller = new ExportsController(
  db,
  service,
  new RateLimiter(redis),
  {} as ObjectStorage,
  flush,
  {} as Config,
);
const member = randomUUID(),
  guest = randomUUID(),
  workspaceId = randomUUID(),
  projectId = randomUUID(),
  docId = randomUUID();
const jobs: string[] = [];
beforeAll(async () => {
  await admin.$client.query(`CREATE DATABASE "${name}"`);
  await migrateDb(db);
  await db
    .insert(users)
    .values([member, guest].map((id) => ({ id, email: id + "@example.com", name: "User" })));
  await db.insert(workspaces).values({ id: workspaceId, name: "Studio", slug: workspaceId });
  await db.insert(workspaceMembers).values({ workspaceId, userId: member, role: "viewer" });
  await db
    .insert(projects)
    .values({ id: projectId, workspaceId, createdBy: member, name: "Project", slug: projectId });
  await db
    .insert(projectGuests)
    .values({ projectId, userId: guest, invitedBy: member, permission: "comment" });
  await db.insert(docs).values({ id: docId, kind: "project", ownerId: projectId });
  const project = projectWith([]);
  await db
    .insert(docCheckpoints)
    .values({ docId, state: Y.encodeStateAsUpdate(project.doc), uptoUpdateId: 0n });
  project.doc.destroy();
});
afterAll(async () => {
  await service.onApplicationShutdown();
  for (const id of jobs) await queue.remove(id);
  await queue.close();
  await redis.quit();
  await db.$client.end();
  await admin.$client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.$client.end();
});
const body = exportRequest.parse({
  profile: "agent",
  target: "download",
  options: { includeComments: true },
});
it("forbids comment guests", async () => {
  await expect(controller.create(projectId, guest, body)).rejects.toMatchObject({
    code: "forbidden",
  });
});
it("pins the same unchanged draft, audits and enqueues each download for a viewer", async () => {
  const cuts = new Set<string>();
  for (let i = 0; i < 2; i++) {
    const { id } = await controller.create(projectId, member, body);
    jobs.push(id);
    const [row] = await db.select().from(exportJobs).where(eq(exportJobs.id, id));
    expect(row).toMatchObject({
      projectId,
      profile: "agent",
      status: "queued",
    });
    expect(row?.versionId).toBeTypeOf("string");
    cuts.add(row!.versionId!);
    expect((await queue.getJob(id))?.data).toEqual({ projectId, jobId: id, options: body.options });
    const [event] = await db.select().from(auditLog).where(eq(auditLog.target, id));
    expect(event).toMatchObject({ workspaceId, actorId: member, action: "export.create" });
  }
  expect(cuts.size).toBe(1);
});

it("audits Git dispatch and exposes a folder conflict only to editors of the connected project", async () => {
  const editor = randomUUID();
  await db.insert(users).values({ id: editor, email: editor + "@example.com", name: "Editor" });
  await db.insert(workspaceMembers).values({ workspaceId, userId: editor, role: "editor" });
  await db.insert(gitConnections).values({
    projectId,
    provider: "github",
    installationRef: "12",
    repo: "org/site",
    branch: "main",
    pathPrefix: "dist",
    exportProfile: "static",
    createdBy: editor,
  });
  const sync = new SyncController(db, service, new RateLimiter(redis));
  const input = SyncRequest.parse({ message: "Release" });
  await expect(sync.create(projectId, member, input)).rejects.toMatchObject({ code: "forbidden" });
  const { id } = await sync.create(projectId, editor, input);
  jobs.push(id);
  expect((await queue.getJob(id))?.data).toEqual({
    projectId,
    jobId: id,
    options: { assetMode: "local" },
  });
  const [event] = await db.select().from(auditLog).where(eq(auditLog.target, id));
  expect(event).toMatchObject({ action: "git.sync", actorId: editor, workspaceId });
  await db
    .update(exportJobs)
    .set({ status: "failed", log: "queued\ncompose\ngit\nexternal_changes" })
    .where(eq(exportJobs.id, id));
  await expect(sync.history(projectId, member)).rejects.toMatchObject({ code: "forbidden" });
  expect(await sync.history(projectId, editor)).toMatchObject({
    author: "Editor",
    history: [
      {
        id,
        author: "Editor",
        actorKind: "user",
        status: "failed",
        message: "Release",
        proposePullRequest: true,
      },
    ],
  });
  await db
    .update(gitConnections)
    .set({ pathPrefix: "other" })
    .where(eq(gitConnections.projectId, projectId));
  expect((await sync.history(projectId, editor)).history).toEqual([]);
});

it("enqueues exactly one pinned Git job for an enabled named version and none when disabled", async () => {
  const editor = randomUUID();
  await db.insert(users).values({ id: editor, email: editor + "@example.com", name: "Editor" });
  await db.insert(workspaceMembers).values({ workspaceId, userId: editor, role: "editor" });
  const versions = new VersionsService(
    db,
    new ProjectsService(db, audit, {} as AccessEventsService),
    audit,
    new RateLimiter(redis),
    flush,
  );
  const [connection] = await db
    .insert(gitConnections)
    .values({
      projectId,
      provider: "github",
      installationRef: "12",
      repo: "org/auto",
      branch: "main",
      pathPrefix: "dist",
      exportProfile: "vite",
      createdBy: editor,
    })
    .returning();
  const listener = new AutoSyncListener(db, versions, service);
  for (const autoSync of [false, true]) {
    await db.update(gitConnections).set({ autoSync }).where(eq(gitConnections.id, connection!.id));
    listener.onModuleInit();
    const version = await versions.create(projectId, editor, { name: "Launch" }, "agent");
    await listener.onModuleDestroy();
    const rows = await db.select().from(exportJobs).where(eq(exportJobs.versionId, version.id));
    expect(rows).toHaveLength(autoSync ? 1 : 0);
    if (autoSync) {
      const job = rows[0]!;
      jobs.push(job.id);
      expect(job).toMatchObject({
        projectId,
        profile: "vite",
        target: "git",
        gitSync: {
          actorId: editor,
          message: "Launch",
          connectionId: connection!.id,
          pullRequest: false,
        },
      });
      expect(await queue.getJob(job.id)).toBeDefined();
      const [event] = await db.select().from(auditLog).where(eq(auditLog.target, job.id));
      expect(event).toMatchObject({ actorKind: "agent", actorId: editor, action: "git.sync" });
    }
  }
});

it("only adopts a signed merge matching a successful Virta PR and its unchanged head", async () => {
  const config = {
    GITHUB_APP_ID: "1",
    GITHUB_APP_SLUG: "app",
    GITHUB_APP_CLIENT_ID: "client",
    GITHUB_APP_CLIENT_SECRET: "test",
    GITHUB_APP_PRIVATE_KEY: "unused",
    GITHUB_APP_WEBHOOK_SECRET: "hook",
    GIT_ENCRYPTION_KEY: "a".repeat(64),
  } as Config;
  const controller = new ConnectionsController(
    {} as GitImportsService,
    db,
    redis,
    config,
    new GitConnections(db, redis, config, {} as ProjectsService, audit, new RateLimiter(redis)),
    audit,
  );
  const repo = "org/merged",
    branch = "main",
    sha = "a".repeat(40),
    merge = "b".repeat(40);
  const [row] = await db
    .insert(gitConnections)
    .values({
      projectId,
      provider: "github",
      installationRef: "12",
      repo,
      branch,
      pathPrefix: "",
      exportProfile: "static",
      createdBy: member,
    })
    .returning();
  const connectionId = row!.id;
  await db.insert(exportJobs).values({
    projectId,
    target: "git",
    profile: "static",
    status: "succeeded",
    gitSync: {
      repo,
      branch,
      pathPrefix: "",
      connectionId,
      actorId: member,
      message: "Release",
      pullRequest: true,
      sha,
      number: 42,
    },
  });
  const deliver = async (head: string, merged: boolean) => {
    const raw = Buffer.from(
      JSON.stringify({
        action: "closed",
        installation: { id: 12 },
        repository: { full_name: repo },
        pull_request: {
          number: 42,
          merged,
          merge_commit_sha: merge,
          head: { ref: "virta/release", sha: head },
          base: { ref: branch },
        },
      }),
    );
    const signature = "sha256=" + createHmac("sha256", "hook").update(raw).digest("hex");
    await controller.webhook(raw, signature, "pull_request", randomUUID());
    const [current] = await db
      .select()
      .from(gitConnections)
      .where(eq(gitConnections.id, connectionId));
    return current?.lastSyncedSha;
  };
  expect(await deliver(sha, false)).toBeNull();
  expect(await deliver("c".repeat(40), true)).toBeNull();
  expect(await deliver(sha, true)).toBe(merge);
});

it("drives ZIP downloads, commit, PR and named-version sync through the MCP tools", async () => {
  // Load the worker only in this test so the API has no runtime dependency on it.
  const { processExport } = await vi.importActual<{
    processExport: (
      database: typeof db,
      payload: z.output<typeof exportJobPayload>,
      external: boolean,
    ) => Promise<string[]>;
  }>("../../../worker/src/jobs/export-worker.fixture");
  const userId = randomUUID(),
    id = randomUUID(),
    rootId = randomUUID();
  await db.insert(users).values({ id: userId, email: userId + "@example.com", name: "Publisher" });
  await db.insert(workspaceMembers).values({ workspaceId, userId, role: "editor" });
  await db
    .insert(projects)
    .values({ id, workspaceId, createdBy: userId, name: "Publish", slug: id });
  await db.insert(docs).values({ id: rootId, kind: "project", ownerId: id });
  const project = projectWith([]);
  await db
    .insert(docCheckpoints)
    .values({ docId: rootId, state: Y.encodeStateAsUpdate(project.doc), uptoUpdateId: 0n });
  project.doc.destroy();
  const limiter = new RateLimiter(redis);
  const access = new ProjectsService(db, audit, {} as AccessEventsService);
  const config = {
    GITHUB_APP_ID: "123",
    GITHUB_APP_SLUG: "app",
    GITHUB_APP_CLIENT_ID: "client",
    GITHUB_APP_CLIENT_SECRET: "test",
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString(),
    GITHUB_APP_WEBHOOK_SECRET: "hook",
    GIT_ENCRYPTION_KEY: "a".repeat(64),
  } as Config;
  const settings = new AgentGitController(
    new GitConnections(db, redis, config, access, audit, limiter),
  );
  const api = new AgentExportsController(
    db,
    service,
    {
      presignGet: (key: string, ttl: number) =>
        Promise.resolve("https://store.test/" + key + "?ttl=" + ttl),
    } as ObjectStorage,
    limiter,
  );
  const credential: McpCredential = {
    userId,
    workspaceId,
    role: "editor",
    clientName: "Studio",
    credentialId: randomUUID(),
    kind: "api_token",
    scopes: ["read", "git", "export"],
  };
  const live: LiveAgentSession = {
    ...credential,
    id: randomUUID(),
    projectRole: "editor",
    projectId: id,
    userName: "Publisher",
  };
  const authenticate = createBearerAuthenticate({
    resource: "https://test/mcp",
    clientKey: () => userId,
    verifier: { verify: () => Promise.resolve(credential) },
  });
  const actor = await authenticate({
    headers: { authorization: "Bearer test-only" },
  } as IncomingMessage);
  const sessions = {
    forProject: () =>
      Promise.resolve({
        id: live.id,
        sessionSecret: "test-session",
        audit: () => Promise.resolve(),
      }),
  };
  const registry = new ToolRegistry({
    sessions: sessions as unknown as ToolRegistryOptions["sessions"],
  });
  const archives = new Map<string, string[]>();
  let external = false;
  const processJob = async (jobId: string) => {
    jobs.push(jobId);
    const payload = exportJobPayload.parse((await queue.getJob(jobId))?.data);
    return processExport(db, payload, external);
  };
  const request: typeof fetch = async (url, init) => {
    if (typeof url !== "string" || typeof init?.body !== "string")
      throw new Error("Expected a JSON bridge request");
    const path = url.split("/").at(-1);
    const input: unknown = JSON.parse(init.body);
    try {
      if (path === "git.connect")
        return Response.json(await settings.connect(credential, agentInputs[path].parse(input)));
      if (path === "git.get")
        return Response.json(await settings.get(credential, agentInputs[path].parse(input)));
      if (path === "git.disconnect")
        return Response.json(await settings.disconnect(credential, agentInputs[path].parse(input)));
      if (path === "export.run" || path === "git.push") {
        const job =
          path === "export.run"
            ? await api.run(live, exportRequest.parse(input))
            : await api.push(live, SyncRequest.parse(input));
        if (external && path === "git.push" && !SyncRequest.parse(input).pullRequest)
          await expect(processJob(job.id)).rejects.toMatchObject({ code: "conflict" });
        else archives.set(job.id, await processJob(job.id));
        return Response.json(job);
      }
      const poll = z.object({ jobId: z.uuid() }).parse(input);
      return Response.json(
        path === "export.status" ? await api.status(live, poll) : await api.gitStatus(live, poll),
      );
    } catch (error) {
      const { body, status } = toErrorResponse(error);
      return Response.json(body, { status });
    }
  };
  const deps = { apiUrl: "https://api.test", request };
  registerExport(registry, deps);
  registerGit(registry, deps);
  const call = async (name: string, input: Record<string, unknown> = {}) =>
    (await registry.call(name, { projectId: id, ...input }, actor)).structuredContent;
  for (const profile of ["static", "vite", "agent"]) {
    const { jobId } = z.object({ jobId: z.uuid() }).parse(await call("export.run", { profile }));
    expect(await call("export.get", { jobId })).toMatchObject({
      status: "succeeded",
      downloadUrl:
        "https://store.test/exports/" + workspaceId + "/" + id + "/" + jobId + ".zip?ttl=300",
    });
    expect(archives.get(jobId)).toEqual(
      expect.arrayContaining([
        "virta.json",
        "flows.json",
        profile === "static"
          ? "index.html"
          : profile === "vite"
            ? "package.json"
            : "design/flows.md",
      ]),
    );
  }
  const repo = "org/site",
    branch = "main";
  const key = grantKey(id, userId);
  const grant = seal(Buffer.from("a".repeat(64), "hex"), key, {
    installation: "12",
    token: "user-grant",
  });
  await redis.set(key, grant.toString("base64"), "EX", 60);
  vi.stubGlobal("fetch", (url: string) =>
    Promise.resolve(
      Response.json(
        url.endsWith("/access_tokens")
          ? { token: "installation", expires_at: "2030-01-01T00:00:00Z" }
          : {
              repositories: [
                { id: 2, full_name: repo, default_branch: branch, permissions: { push: true } },
              ],
            },
      ),
    ),
  );
  try {
    expect(await call("git.get")).toEqual({
      configured: true,
      connection: null,
      repositories: [{ repo, branch }],
    });
    expect(
      await call("git.connect", { repo, branch, path: "dist", profile: "static", autoSync: true }),
    ).toMatchObject({ autoSync: true });
  } finally {
    vi.unstubAllGlobals();
  }
  expect(await redis.get(key)).toBeNull();
  expect(await call("git.get")).toMatchObject({
    connection: { repo, autoSync: true },
    repositories: [],
  });
  const expected = { repo, branch, pathPrefix: "dist", exportProfile: "static", autoSync: true };
  expect(await call("git.push", { expected, message: "Release" })).toMatchObject({
    commitUrl: expect.stringContaining("/commit/") as string,
  });
  external = true;
  expect(await call("git.push", { expected, message: "Blocked" })).toMatchObject({
    reason: "external_changes",
    proposePullRequest: true,
  });
  expect(
    await call("git.push", { expected, message: "Propose", openPullRequest: true }),
  ).toMatchObject({
    prUrl: expect.stringContaining("/pull/42") as string,
  });
  const author = randomUUID();
  await db.insert(users).values({ id: author, email: author + "@example.com", name: "Author" });
  await db.insert(workspaceMembers).values({ workspaceId, userId: author, role: "editor" });
  const versions = new VersionsService(db, access, audit, limiter, flush);
  const listener = new AutoSyncListener(db, versions, service);
  listener.onModuleInit();
  const version = await versions
    .create(id, author, { name: "Automatic" }, "agent")
    .finally(() => listener.onModuleDestroy());
  const [job] = await db.select().from(exportJobs).where(eq(exportJobs.versionId, version.id));
  expect(job?.gitSync).toMatchObject({ automatic: true, message: "Automatic" });
  await expect(processJob(job!.id)).rejects.toMatchObject({ code: "conflict" });

  expect(await call("git.disconnect", { confirm: true })).toEqual({ disconnected: true });
  expect(await call("git.get")).toMatchObject({ connection: null });
});
