import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import { projectDocToJSON, CURRENT_SCHEMA_VERSION } from "@virta/schema";
import {
  ACCESS_EVENTS_CHANNEL,
  subscribeAccessEvents,
  type AccessChangedEvent,
} from "@virta/schema/access-events";
import {
  gitConnections,
  auditLog,
  createDb,
  docCheckpoints,
  docs,
  projectGuests,
  projectMembersOverride,
  type Db,
} from "@virta/schema/db";
import { and, asc, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig, type Config } from "../config/config";
import type { NestExpressApplication } from "@nestjs/platform-express";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const adminUrl = process.env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();
const redisUrl = (() => {
  const url = new URL(process.env["REDIS_URL"] ?? "");
  url.pathname = "/13";
  return url.toString();
})();
const mailApi = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;

type MailpitMessage = { Subject: string; Text: string; HTML: string };
type Workspace = { id: string; name: string; slug: string; role: string; createdAt: string };
type Member = { userId: string; email: string; name: string; role: string };

async function readMail(to: string): Promise<MailpitMessage> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const query = new URLSearchParams({ query: `to:"${to}"` });
    const res = await fetch(`${mailApi}/search?${query.toString()}`);
    const body = (await res.json()) as { messages: { ID: string }[] };
    const newest = body.messages[0];
    if (newest) {
      return (await (await fetch(`${mailApi}/message/${newest.ID}`)).json()) as MailpitMessage;
    }
    await delay(100);
  }
  throw new Error(`No email for ${to}`);
}

describe("projects", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let app: NestExpressApplication;
  let base: string;
  let config: Config;

  const email = () => `user-${randomUUID()}@example.com`;
  const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`;

  /** Emailed links point at API_URL; the test server listens on an ephemeral port instead. */
  const verifyLink = (link: string) => {
    const url = new URL(link);
    return fetch(`${base}${url.pathname}${url.search}`, { redirect: "manual" });
  };

  const sessionCookie = (res: Response): string => {
    const header = res.headers.getSetCookie().find((c) => c.startsWith("virta_session="));
    if (!header) throw new Error("No session cookie");
    return header.split(";")[0] ?? "";
  };

  /** Real sign-in through the emailed magic link; returns the cookie and the new user id. */
  const signIn = async (address = email(), locale?: string) => {
    const res = await fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip() },
      body: JSON.stringify(locale ? { email: address, locale } : { email: address }),
    });
    expect(res.status).toBe(202);
    const link = /(https?:\/\/\S+\/auth\/magic-link\/verify\?token=[\w-]+)/.exec(
      (await readMail(address)).Text,
    )?.[1];
    const verified = await verifyLink(link ?? "");
    const cookie = sessionCookie(verified);
    const profile = (await (await fetch(`${base}/auth/me`, { headers: { cookie } })).json()) as {
      id: string;
    };
    return { cookie, id: profile.id, email: address };
  };

  const call = (cookie: string | undefined, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const createWorkspace = async (cookie: string, name = "Studio", slug?: string) => {
    const res = await call(cookie, "POST", "/workspaces", slug ? { name, slug } : { name });
    expect(res.status).toBe(201);
    return (await res.json()) as Workspace;
  };

  const addMember = async (
    cookie: string,
    workspaceId: string,
    address: string,
    role: string,
  ): Promise<Member> => {
    const res = await call(cookie, "POST", `/workspaces/${workspaceId}/members`, {
      email: address,
      role,
    });
    expect(res.status).toBe(201);
    return (await res.json()) as Member;
  };

  const auditRows = (workspaceId: string, action: string) =>
    db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, action)))
      .orderBy(asc(auditLog.id));

  const errorCode = async (res: Response) =>
    ((await res.json()) as { error: { code: string } }).error.code;

  const github = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    const path = req.url?.split("?")[0];
    if (path === "/login/oauth/access_token")
      return void res.end(JSON.stringify({ access_token: "user-token" }));
    if (
      path === "/user/installations/42/repositories" &&
      req.headers.authorization === "Bearer user-token"
    )
      return void res.end(
        JSON.stringify({
          repositories: [
            {
              id: 15,
              full_name: "studio/site",
              default_branch: "main",
              permissions: { push: true },
            },
            {
              id: 16,
              full_name: "studio/readonly",
              default_branch: "main",
              permissions: { push: false },
            },
          ],
        }),
      );
    if (
      path === "/app/installations/42/access_tokens" &&
      req.headers.authorization?.startsWith("Bearer ")
    ) {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        body += chunk;
      });
      req.on("end", () => {
        if (
          JSON.stringify((JSON.parse(body) as { repository_ids: number[] }).repository_ids) !==
          "[15]"
        )
          res.statusCode = 403;
        res.end(
          JSON.stringify({
            token: "scoped-installation-token",
            expires_at: new Date(Date.now() + 3600000).toISOString(),
          }),
        );
      });
      return;
    }
    res.writeHead(404).end();
  });
  beforeAll(async () => {
    await new Promise<void>((resolve) => github.listen(0, "127.0.0.1", resolve));
    const address = github.address();
    if (!address || typeof address === "string") throw new Error("Missing GitHub mock address");
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();

    config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      GITHUB_BASE_URL: undefined,
      GITHUB_API_URL: "http://127.0.0.1:" + address.port,
      GITHUB_APP_ID: "123",
      GITHUB_APP_SLUG: "studio-app",
      GITHUB_APP_CLIENT_ID: "client",
      GITHUB_APP_CLIENT_SECRET: "secret",
      GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
        .privateKey.export({ format: "pem", type: "pkcs8" })
        .toString(),
      GITHUB_APP_WEBHOOK_SECRET: "hook-secret",
      GIT_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
      LOG_LEVEL: "error",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      TRUST_PROXY: "true",
      SESSION_COOKIE_SECURE: "false",
      INVITE_USER_LIMIT: "5",
      INVITE_WORKSPACE_LIMIT: "7",
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CONFIG)
      .useValue(config)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttp(app, config);
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  });

  afterAll(async () => {
    github.close();
    await app.close();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  type Project = {
    id: string;
    workspaceId: string;
    name: string;
    slug: string;
    rootDocId: string;
    role: string;
    archivedAt: string | null;
  };

  const createProject = async (cookie: string, workspaceId: string, name = "Landing") => {
    const res = await call(cookie, "POST", `/workspaces/${workspaceId}/projects`, { name });
    expect(res.status).toBe(201);
    return (await res.json()) as Project;
  };

  const listProjects = async (cookie: string, workspaceId: string, query = "") => {
    const res = await call(cookie, "GET", `/workspaces/${workspaceId}/projects${query}`);
    expect(res.status).toBe(200);
    return (await res.json()) as (Project & { lastOpenedAt: string | null })[];
  };

  /** Owner creates a workspace with an editor and a viewer as members. */
  const setup = async () => {
    const owner = await signIn();
    const editor = await signIn();
    const viewer = await signIn();
    const workspace = await createWorkspace(owner.cookie);
    await addMember(owner.cookie, workspace.id, editor.email, "editor");
    await addMember(owner.cookie, workspace.id, viewer.email, "viewer");
    return { owner, editor, viewer, workspace };
  };

  it("binds GitHub authorization to an editor, audits changes and deduplicates deliveries", async ({
    onTestFinished,
  }) => {
    const originalFetch = globalThis.fetch;
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) =>
        originalFetch(
          input === "https://github.com/login/oauth/access_token"
            ? config.GITHUB_API_URL + "/login/oauth/access_token"
            : input,
          init,
        ),
      );
    onTestFinished(() => {
      mock.mockRestore();
    });
    const { editor, viewer, workspace } = await setup();
    const project = await createProject(editor.cookie, workspace.id);
    const path = "/projects/" + project.id + "/git";
    const settings = {
      repo: "studio/site",
      branch: "main",
      pathPrefix: "dist",
      exportProfile: "static",
    };
    for (const method of ["GET", "PUT", "DELETE"]) {
      const denied = await call(
        viewer.cookie,
        method,
        path,
        method === "PUT" ? settings : undefined,
      );
      expect(denied.status).toBe(403);
      expect(await errorCode(denied)).toBe("forbidden");
    }
    const connect = async () => {
      const start = await call(editor.cookie, "POST", path + "/install");
      const state = new URL(((await start.json()) as { url: string }).url).searchParams.get(
        "state",
      );
      const setupUrl = base + "/git/github/setup?installation_id=42&state=" + state;
      const redirect = await fetch(setupUrl, {
        headers: { cookie: editor.cookie },
        redirect: "manual",
      });
      expect(redirect.status).toBe(302);
      const next = new URL(redirect.headers.get("location")!).searchParams.get("state");
      const callback = "/git/github/callback?code=abc&state=" + next;
      expect((await call(editor.cookie, "GET", callback)).status).toBe(200);
      expect((await call(editor.cookie, "GET", callback)).status).toBe(403);
      expect(await (await call(editor.cookie, "GET", path + "/repositories")).json()).toEqual([
        { repo: "studio/site", branch: "main" },
      ]);
      expect(
        (await call(editor.cookie, "PUT", path, { ...settings, repo: "studio/readonly" })).status,
      ).toBe(403);
      expect((await call(editor.cookie, "PUT", path, settings)).status).toBe(200);
    };
    await connect();
    const rows = () =>
      db.select().from(gitConnections).where(eq(gitConnections.projectId, project.id));
    const [created] = await rows();
    expect(created?.installationRef).toBe("42");
    expect(created?.credentialsEncrypted).toBeNull();
    const updated = { ...settings, branch: "release" };
    expect((await call(editor.cookie, "PUT", path, updated)).status).toBe(200);
    expect(await (await call(editor.cookie, "GET", path)).json()).toEqual({
      configured: true,
      connection: { ...updated, autoSync: false },
    });
    expect((await call(editor.cookie, "DELETE", path)).status).toBe(204);
    expect(await rows()).toEqual([]);
    expect(await auditRows(workspace.id, "git.connect")).toHaveLength(2);
    expect(await auditRows(workspace.id, "git.disconnect")).toHaveLength(1);
    await connect();
    const body = '{ "action":"deleted", "installation":{"id":42} }';
    const delivery = randomUUID();
    const deliver = (signature: string) =>
      fetch(base + "/git/github/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": "installation",
          "x-github-delivery": delivery,
          "x-hub-signature-256": signature,
        },
        body,
      });
    expect((await deliver("invalid")).status).toBe(403);
    expect(await rows()).toHaveLength(1);
    const signature = "sha256=" + createHmac("sha256", "hook-secret").update(body).digest("hex");
    expect((await deliver(signature)).status).toBe(204);
    expect(await rows()).toEqual([]);
    await connect();
    expect((await deliver(signature)).status).toBe(204);
    expect(await rows()).toHaveLength(1);
  });

  it("requires authentication", async () => {
    const id = randomUUID();
    expect(
      (await call(undefined, "POST", `/workspaces/${id}/projects`, { name: "X" })).status,
    ).toBe(401);
    expect((await call(undefined, "GET", `/workspaces/${id}/projects`)).status).toBe(401);
    expect((await call(undefined, "GET", `/projects/${id}`)).status).toBe(401);
  });

  it("lets an editor create a project and forbids a viewer", async () => {
    const { editor, viewer, workspace } = await setup();
    const project = await createProject(editor.cookie, workspace.id, "Café Landing");
    expect(project).toMatchObject({
      workspaceId: workspace.id,
      name: "Café Landing",
      slug: "cafe-landing",
      role: "editor",
      archivedAt: null,
    });

    const denied = await call(viewer.cookie, "POST", `/workspaces/${workspace.id}/projects`, {
      name: "Nope",
    });
    expect(denied.status).toBe(403);
    expect(await errorCode(denied)).toBe("forbidden");

    const outsider = await signIn();
    const outsiderRes = await call(
      outsider.cookie,
      "POST",
      `/workspaces/${workspace.id}/projects`,
      {
        name: "Nope",
      },
    );
    expect(outsiderRes.status).toBe(403);
  });

  it("creates the project doc and a checkpoint that decodes to a valid project doc", async () => {
    const { editor, workspace } = await setup();
    const project = await createProject(editor.cookie, workspace.id);

    const [doc] = await db
      .select()
      .from(docs)
      .where(and(eq(docs.ownerId, project.id), eq(docs.kind, "project")));
    expect(doc).toMatchObject({ schemaVersion: CURRENT_SCHEMA_VERSION, parentDocId: null });
    const fetched = await call(editor.cookie, "GET", `/projects/${project.id}`);
    expect(await fetched.json()).toMatchObject({ rootDocId: doc?.id });
    expect(project.rootDocId).toBe(doc?.id);
    const listed = await listProjects(editor.cookie, workspace.id);
    expect(listed.map((p) => p.rootDocId)).toEqual([doc?.id]);
    const checkpoints = await db
      .select()
      .from(docCheckpoints)
      .where(eq(docCheckpoints.docId, doc?.id ?? ""));
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]?.uptoUpdateId).toBe(0n);

    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, new Uint8Array(checkpoints[0]?.state ?? Buffer.alloc(0)));
    const json = projectDocToJSON(ydoc);
    expect(json.meta.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(json.meta.settings.breakpoints.map((b) => [b.id, b.width])).toEqual([
      ["desktop", 1440],
      ["tablet", 768],
      ["mobile", 390],
    ]);
    expect(json.meta.settings.defaultBreakpointId).toBe("desktop");
    const boards = Object.values(json.boards);
    expect(boards).toHaveLength(1);
    expect(boards[0]).toMatchObject({ name: "Board 1", order: 0 });

    const [row] = await auditRows(workspace.id, "project.create");
    expect(row).toMatchObject({ actorId: editor.id, target: project.id });
  });

  it("resolves slug collisions and honours explicit slugs", async () => {
    const { editor, workspace } = await setup();
    const first = await createProject(editor.cookie, workspace.id, "Same");
    const second = await createProject(editor.cookie, workspace.id, "Same");
    expect(first.slug).toBe("same");
    expect(second.slug).toMatch(/^same-[a-z0-9]{6}$/);

    const dup = await call(editor.cookie, "POST", `/workspaces/${workspace.id}/projects`, {
      name: "Other",
      slug: "same",
    });
    expect(dup.status).toBe(409);
    const bad = await call(editor.cookie, "POST", `/workspaces/${workspace.id}/projects`, {
      name: "",
    });
    expect(bad.status).toBe(400);
  });

  it("excludes archived projects by default and lists them with ?archived=true", async () => {
    const { owner, editor, viewer, workspace } = await setup();
    const keep = await createProject(editor.cookie, workspace.id, "Keep");
    const old = await createProject(editor.cookie, workspace.id, "Old");
    // The channel is global: keep only this project's events.
    const events: AccessChangedEvent[] = [];
    const subscriber = redis.duplicate();
    const unsubscribe = await subscribeAccessEvents(
      subscriber,
      (event) => {
        if (event.projectId === old.id) events.push(event);
      },
      ACCESS_EVENTS_CHANNEL,
    );

    expect((await call(viewer.cookie, "POST", `/projects/${old.id}/archive`)).status).toBe(403);
    const archived = await call(editor.cookie, "POST", `/projects/${old.id}/archive`);
    expect(archived.status).toBe(200);
    expect(((await archived.json()) as Project).archivedAt).not.toBeNull();
    await call(editor.cookie, "POST", `/projects/${old.id}/archive`);

    expect((await listProjects(owner.cookie, workspace.id)).map((p) => p.id)).toEqual([keep.id]);
    expect(
      (await listProjects(owner.cookie, workspace.id, "?archived=true")).map((p) => p.id),
    ).toEqual([old.id]);
    expect((await call(owner.cookie, "GET", `/projects/${old.id}`)).status).toBe(200);

    const restored = await call(owner.cookie, "POST", `/projects/${old.id}/unarchive`);
    expect(((await restored.json()) as Project).archivedAt).toBeNull();
    expect(await listProjects(owner.cookie, workspace.id, "?archived=true")).toEqual([]);

    expect(await auditRows(workspace.id, "project.archive")).toHaveLength(1);
    expect(await auditRows(workspace.id, "project.unarchive")).toHaveLength(1);

    // Live collab connections re-authorize on each real change, not on the idempotent repeat.
    for (let attempt = 0; attempt < 100 && events.length < 2; attempt++) await delay(20);
    await unsubscribe();
    subscriber.disconnect();
    expect(events).toEqual([{ projectId: old.id }, { projectId: old.id }]);
  });

  it("gets and renames projects with permission checks", async () => {
    const { owner, editor, viewer, workspace } = await setup();
    const project = await createProject(editor.cookie, workspace.id, "Before");

    const asViewer = await call(viewer.cookie, "GET", `/projects/${project.id}`);
    expect(((await asViewer.json()) as Project).role).toBe("viewer");
    expect(
      (await call(viewer.cookie, "PATCH", `/projects/${project.id}`, { name: "X" })).status,
    ).toBe(403);

    const renamed = await call(editor.cookie, "PATCH", `/projects/${project.id}`, {
      name: "After",
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: "After", slug: project.slug });
    const [row] = await auditRows(workspace.id, "project.rename");
    expect(row?.meta).toMatchObject({ from: { name: "Before" }, to: { name: "After" } });

    const outsider = await signIn();
    expect((await call(outsider.cookie, "GET", `/projects/${project.id}`)).status).toBe(403);
    expect((await call(owner.cookie, "GET", `/projects/${randomUUID()}`)).status).toBe(403);
    expect((await call(owner.cookie, "GET", "/projects/not-a-uuid")).status).toBe(400);
  });

  it("keeps opens and stars independent per reader", async () => {
    const { workspace, editor, viewer } = await setup();
    const project = await createProject(editor.cookie, workspace.id);
    const path = "/projects/" + project.id;
    const star = (cookie: string, starred: boolean) =>
      call(cookie, "PATCH", path + "/star", { starred });
    expect((await star((await signIn()).cookie, true)).status).toBe(403);
    expect((await star(viewer.cookie, true)).status).toBe(200);
    expect(await listProjects(viewer.cookie, workspace.id)).toMatchObject([
      { mine: false, starred: true, lastOpenedAt: null, frameCount: 0 },
    ]);
    expect((await call(viewer.cookie, "GET", path)).status).toBe(200);
    const [opened] = await listProjects(viewer.cookie, workspace.id);
    expect(opened?.lastOpenedAt).toBeTypeOf("string");
    expect(opened).toMatchObject({ starred: true });
    expect((await star(viewer.cookie, false)).status).toBe(200);
    expect(await listProjects(viewer.cookie, workspace.id)).toMatchObject([
      { starred: false, lastOpenedAt: opened?.lastOpenedAt },
    ]);
    expect(await listProjects(editor.cookie, workspace.id)).toMatchObject([
      { mine: true, starred: false, lastOpenedAt: null },
    ]);
  });

  it("restricts members with overrides but never hides the project", async () => {
    const { owner, editor, workspace } = await setup();
    const project = await createProject(owner.cookie, workspace.id, "Restricted");
    await db
      .insert(projectMembersOverride)
      .values({ projectId: project.id, userId: editor.id, role: "viewer" });

    const listed = await listProjects(editor.cookie, workspace.id);
    expect(listed).toEqual([
      expect.objectContaining({ id: project.id, role: "viewer", restricted: true }),
    ]);
    expect(
      (await call(editor.cookie, "PATCH", `/projects/${project.id}`, { name: "X" })).status,
    ).toBe(403);
    expect((await call(editor.cookie, "POST", `/projects/${project.id}/archive`)).status).toBe(403);
  });

  it("shows guests only the projects they are invited to", async () => {
    const { owner, workspace } = await setup();
    const shared = await createProject(owner.cookie, workspace.id, "Shared");
    const hidden = await createProject(owner.cookie, workspace.id, "Hidden");
    const guest = await signIn();

    const before = await call(guest.cookie, "GET", `/workspaces/${workspace.id}/projects`);
    expect(before.status).toBe(403);

    await db.insert(projectGuests).values({
      projectId: shared.id,
      userId: guest.id,
      permission: "comment",
      invitedBy: owner.id,
    });

    const listed = await listProjects(guest.cookie, workspace.id);
    expect(listed).toEqual([
      expect.objectContaining({ id: shared.id, role: "guest-comment", guestCount: 1 }),
    ]);
    expect((await call(guest.cookie, "GET", `/projects/${shared.id}`)).status).toBe(200);
    expect((await call(guest.cookie, "GET", `/projects/${hidden.id}`)).status).toBe(403);
    expect(
      (await call(guest.cookie, "PATCH", `/projects/${shared.id}`, { name: "X" })).status,
    ).toBe(403);
    expect(
      (await call(guest.cookie, "POST", `/workspaces/${workspace.id}/projects`, { name: "X" }))
        .status,
    ).toBe(403);
  });
});
