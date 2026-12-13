import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assetAliases,
  agentSessions,
  apiTokens,
  assets,
  auditLog,
  commentMentions,
  commentReactions,
  commentReads,
  commentThreads,
  comments,
  createDb,
  exportJobs,
  gitConnections,
  notifications,
  docCheckpoints,
  docs,
  docUpdates,
  libraries,
  libraryVersions,
  projectLibraryLinks,
  projectVersions,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "../packages/schema/src/db";
import { BoardId, NodeId } from "../packages/schema/src/doc/ids";
import { loadEnv } from "./env";

const env = loadEnv();
const adminUrl = env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();

function migrate(): string {
  return execFileSync("pnpm", ["db:migrate"], {
    cwd: import.meta.dirname + "/..",
    env: { ...process.env, DATABASE_URL: testUrl },
    encoding: "utf8",
  });
}

describe("database schema", () => {
  const admin = postgres(adminUrl, { max: 1 });
  let db: Db;

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    migrate();
    db = createDb(testUrl);
  });

  afterAll(async () => {
    await db.$client.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("is idempotent when migrations are applied again", async () => {
    expect(() => migrate()).not.toThrow();
    const rows = await db.$client.query("SELECT count(*)::int AS n FROM users");
    expect(rows.rows[0]).toEqual({ n: 0 });
  });

  it("inserts and reads back a user, workspace, member and project", async () => {
    const [user] = await db
      .insert(users)
      .values({ email: "ada@example.com", name: "Ada" })
      .returning();
    const [workspace] = await db
      .insert(workspaces)
      .values({ name: "Acme", slug: "acme" })
      .returning();
    if (!user || !workspace) throw new Error("insert failed");
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: workspace.id, userId: user.id, role: "admin" });
    const [project] = await db
      .insert(projects)
      .values({ workspaceId: workspace.id, name: "Site", slug: "site", createdBy: user.id })
      .returning();
    if (!project) throw new Error("insert failed");

    const member = await db.query.workspaceMembers.findFirst({
      where: eq(workspaceMembers.workspaceId, workspace.id),
    });
    const found = await db.select().from(projects).where(eq(projects.id, project.id));
    expect(member).toEqual({ workspaceId: workspace.id, userId: user.id, role: "admin" });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ workspaceId: workspace.id, slug: "site", archivedAt: null });
    expect(user.locale).toBeNull();
  });

  it("enforces case-insensitive unique emails", async () => {
    await db.insert(users).values({ email: "Grace@Example.com", name: "Grace" });
    await expect(
      db.insert(users).values({ email: "grace@example.COM", name: "Grace 2" }),
    ).rejects.toThrow();
    const rows = await db.select().from(users).where(eq(users.email, "GRACE@EXAMPLE.COM"));
    expect(rows).toHaveLength(1);
  });

  async function seedProject(slug: string) {
    const [user] = await db
      .insert(users)
      .values({ email: `${slug}@example.com`, name: slug })
      .returning();
    const [workspace] = await db.insert(workspaces).values({ name: slug, slug }).returning();
    if (!user || !workspace) throw new Error("insert failed");
    const [project] = await db
      .insert(projects)
      .values({ workspaceId: workspace.id, name: slug, slug, createdBy: user.id })
      .returning();
    if (!project) throw new Error("insert failed");
    return { user, workspace, project };
  }

  it("stores page subdocuments, ordered updates and checkpoints", async () => {
    const { project } = await seedProject("collab");
    const [root] = await db
      .insert(docs)
      .values({ kind: "project", ownerId: project.id })
      .returning();
    if (!root) throw new Error("insert failed");
    const [page] = await db
      .insert(docs)
      .values({ kind: "page", ownerId: project.id, parentDocId: root.id })
      .returning();
    expect(page).toMatchObject({ kind: "page", parentDocId: root.id, schemaVersion: 1 });
    if (!page) throw new Error("insert failed");

    const inserted = await db
      .insert(docUpdates)
      .values(
        [1, 2, 3, 4].map((n) => ({
          docId: page.id,
          update: new Uint8Array([n, 255]),
          actorKind: "user" as const,
        })),
      )
      .returning();
    const ids = inserted.map((u) => u.id);
    const second = ids[1];
    if (second === undefined) throw new Error("missing update");
    const [checkpoint] = await db
      .insert(docCheckpoints)
      .values({ docId: page.id, state: new Uint8Array([9, 9]), uptoUpdateId: second })
      .returning();
    if (!checkpoint) throw new Error("insert failed");
    expect(checkpoint.state).toEqual(new Uint8Array([9, 9]));

    const after = await db
      .select()
      .from(docUpdates)
      .where(and(eq(docUpdates.docId, page.id), gt(docUpdates.id, checkpoint.uptoUpdateId)))
      .orderBy(docUpdates.id);
    expect(after.map((u) => u.id)).toEqual(ids.slice(2));
    expect(after[0]?.update).toEqual(new Uint8Array([3, 255]));

    await expect(
      db.insert(docs).values({ kind: "project", ownerId: project.id }),
    ).rejects.toThrow();

    await db.delete(docs).where(eq(docs.id, root.id));
    expect(await db.select().from(docUpdates).where(eq(docUpdates.docId, page.id))).toEqual([]);
  });

  it("indexes the asset lookup by workspace and hash, one row per upload", async () => {
    const { user, workspace, project } = await seedProject("assets");
    const hash = "a".repeat(64);
    const base = {
      workspaceId: workspace.id,
      kind: "image" as const,
      name: "logo.png",
      mime: "image/png",
      size: 1024,
      sha256: hash,
      storageKey: `ws/${workspace.id}/${hash}`,
      createdBy: user.id,
    };
    const [asset] = await db.insert(assets).values(base).returning();
    if (!asset) throw new Error("insert failed");
    // A second upload of the same bytes gets its own row pointing at the same stored object.
    const [again] = await db.insert(assets).values(base).returning();
    if (!again) throw new Error("insert failed");
    await db
      .insert(assetAliases)
      .values({ projectId: project.id, alias: "logo", assetId: asset.id });
    await expect(
      db.insert(assetAliases).values({ projectId: project.id, alias: "logo", assetId: asset.id }),
    ).rejects.toThrow();

    const found = await db
      .select()
      .from(assets)
      .where(and(eq(assets.workspaceId, workspace.id), eq(assets.sha256, hash)));
    expect(found.map((row) => row.storageKey)).toEqual([base.storageKey, base.storageKey]);
    await db.delete(assets).where(eq(assets.id, again.id));

    await db.execute(sql`SET enable_seqscan = off`);
    const plan = await db.execute(
      sql`EXPLAIN SELECT id FROM assets WHERE workspace_id = ${workspace.id} AND sha256 = ${hash}`,
    );
    expect(JSON.stringify(plan.rows)).toContain("assets_workspace_id_sha256_idx");

    await db.update(users).set({ avatarAssetId: asset.id }).where(eq(users.id, user.id));
    await db.delete(assets).where(eq(assets.id, asset.id));
    const [reloaded] = await db.select().from(users).where(eq(users.id, user.id));
    expect(reloaded?.avatarAssetId).toBeNull();
    expect(await db.select().from(assetAliases)).toEqual([]);
  });

  it("keeps a shared asset when the project that uploaded it is deleted", async () => {
    const { user, workspace, project } = await seedProject("assetgc");
    const hash = "b".repeat(64);
    const [asset] = await db
      .insert(assets)
      .values({
        workspaceId: workspace.id,
        projectId: project.id,
        kind: "image",
        name: "shared.png",
        mime: "image/png",
        size: 10,
        sha256: hash,
        storageKey: `ws/${workspace.id}/${hash}`,
        createdBy: user.id,
      })
      .returning();
    if (!asset) throw new Error("insert failed");
    await db
      .insert(assetAliases)
      .values({ projectId: project.id, alias: "shared", assetId: asset.id });

    await db.delete(projects).where(eq(projects.id, project.id));

    const [kept] = await db.select().from(assets).where(eq(assets.id, asset.id));
    expect(kept?.projectId).toBeNull();
    expect(await db.select().from(assetAliases).where(eq(assetAliases.assetId, asset.id))).toEqual(
      [],
    );
  });

  it("links libraries, versions and project versions to checkpoints", async () => {
    const { user, workspace, project } = await seedProject("libs");
    const [libDoc] = await db
      .insert(docs)
      .values({ kind: "library", ownerId: workspace.id })
      .returning();
    const [projDoc] = await db
      .insert(docs)
      .values({ kind: "project", ownerId: project.id })
      .returning();
    if (!libDoc || !projDoc) throw new Error("insert failed");
    const [update] = await db
      .insert(docUpdates)
      .values({ docId: libDoc.id, update: new Uint8Array([1]), actorKind: "agent" })
      .returning();
    if (!update) throw new Error("insert failed");
    const [checkpoint] = await db
      .insert(docCheckpoints)
      .values({ docId: libDoc.id, state: new Uint8Array([1]), uptoUpdateId: update.id })
      .returning();
    const [projCheckpoint] = await db
      .insert(docCheckpoints)
      .values({ docId: projDoc.id, state: new Uint8Array([2]), uptoUpdateId: update.id })
      .returning();
    const [lib] = await db
      .insert(libraries)
      .values({ scope: "workspace", workspaceId: workspace.id, name: "Core", docId: libDoc.id })
      .returning();
    if (!checkpoint || !projCheckpoint || !lib) throw new Error("insert failed");

    await expect(
      db.insert(libraries).values({
        scope: "project",
        workspaceId: workspace.id,
        name: "Bad",
        docId: projDoc.id,
      }),
    ).rejects.toThrow();

    const [version] = await db
      .insert(libraryVersions)
      .values({
        libraryId: lib.id,
        number: 1,
        changelog: "first",
        publishedBy: user.id,
        docCheckpointId: checkpoint.id,
      })
      .returning();
    if (!version) throw new Error("insert failed");
    await expect(
      db.insert(libraryVersions).values({
        libraryId: lib.id,
        number: 1,
        publishedBy: user.id,
        docCheckpointId: checkpoint.id,
      }),
    ).rejects.toThrow();
    await db
      .insert(projectLibraryLinks)
      .values({ projectId: project.id, libraryId: lib.id, pinnedVersionId: version.id });
    await db.insert(projectVersions).values({
      projectId: project.id,
      checkpointId: projCheckpoint.id,
      kind: "named",
      name: "v1",
      createdBy: user.id,
    });

    await expect(
      db.delete(docCheckpoints).where(eq(docCheckpoints.id, projCheckpoint.id)),
    ).rejects.toThrow();
    await db.delete(libraryVersions).where(eq(libraryVersions.id, version.id));
    const [link] = await db.select().from(projectLibraryLinks);
    expect(link?.pinnedVersionId).toBeNull();

    await db.delete(projects).where(eq(projects.id, project.id));
    expect(await db.select().from(projectVersions)).toEqual([]);
    expect(await db.select().from(projectLibraryLinks)).toEqual([]);
  });

  it("creates every table listed in the data model spec", async () => {
    const specTables = [
      "users",
      "identities",
      "workspaces",
      "workspace_members",
      "workspace_invites",
      "projects",
      "project_guests",
      "project_members_override",
      "project_user_state",
      "share_links",
      "libraries",
      "project_library_links",
      "project_library_component_pins",
      "library_versions",
      "library_version_sources",
      "docs",
      "frame_thumbnails",
      "doc_updates",
      "doc_checkpoints",
      "project_versions",
      "project_version_sources",
      "assets",
      "asset_aliases",
      "project_asset_references",
      // Operational tables of the upload flow (M4-02): upload requests and the job outbox.
      "asset_uploads",
      "asset_job_outbox",
      "comment_threads",
      "comments",
      "comment_mail",
      "comment_mentions",
      "comment_reactions",
      "comment_reads",
      "git_connections",
      "git_imports",
      "export_jobs",
      "api_tokens",
      "agent_sessions",
      // OAuth authorizations of MCP clients, their tokens and registered clients (M11-03).
      "oauth_clients",
      "oauth_grants",
      "oauth_tokens",
      "notifications",
      "audit_log",
    ];
    const rows = await db.$client.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT LIKE '\\_\\_%'",
    );
    expect(rows.rows.map((r) => r.table_name).sort()).toEqual([...specTables].sort());
  });

  it("stores comment threads with a JSONB anchor, comments, mentions, reactions and reads", async () => {
    const { user, project } = await seedProject("comments");
    const anchor = {
      kind: "node" as const,
      boardId: BoardId.parse("board0000001"),
      nodeId: NodeId.parse("node00000001"),
      rx: 0.25,
      ry: 0.5,
    };
    const [thread] = await db
      .insert(commentThreads)
      .values({ projectId: project.id, boardId: "board0000001", anchor, createdBy: user.id })
      .returning();
    if (!thread) throw new Error("insert failed");
    expect(thread.status).toBe("open");
    expect(thread.anchor).toEqual(anchor);
    const hit = await db.execute(
      sql`SELECT id FROM comment_threads WHERE anchor->>'nodeId' = 'node00000001'`,
    );
    expect(hit.rows).toHaveLength(1);

    const [comment] = await db
      .insert(comments)
      .values({
        threadId: thread.id,
        authorId: user.id,
        authorKind: "user",
        body: { type: "doc", content: [{ type: "text", text: "hi" }] },
      })
      .returning();
    if (!comment) throw new Error("insert failed");
    await db.insert(commentMentions).values({ commentId: comment.id, userId: user.id });
    await db
      .insert(commentReactions)
      .values({ commentId: comment.id, userId: user.id, emoji: "+1" });
    await expect(
      db.insert(commentReactions).values({ commentId: comment.id, userId: user.id, emoji: "+1" }),
    ).rejects.toThrow();
    await db.insert(commentReads).values({ threadId: thread.id, userId: user.id });
    expect(comment.deletedAt).toBeNull();

    await db.delete(commentThreads).where(eq(commentThreads.id, thread.id));
    expect(await db.select().from(comments).where(eq(comments.id, comment.id))).toEqual([]);
    expect(await db.select().from(commentMentions)).toEqual([]);
    expect(await db.select().from(commentReactions)).toEqual([]);
  });

  it("stores notifications, tokens, sessions, git connections, export jobs and audit rows", async () => {
    const { user, workspace, project } = await seedProject("misc");
    const [note] = await db
      .insert(notifications)
      .values({ userId: user.id, kind: "mention", payload: { threadId: "t1" } })
      .returning();
    if (!note) throw new Error("insert failed");
    expect(note.readAt).toBeNull();
    const unread = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, user.id), isNull(notifications.readAt)));
    expect(unread).toHaveLength(1);

    const [token] = await db
      .insert(apiTokens)
      .values({
        userId: user.id,
        workspaceId: workspace.id,
        name: "ci",
        scopes: ["read", "write"],
        hash: "h".repeat(64),
        prefix: "vrt_abcdefgh",
      })
      .returning();
    if (!token) throw new Error("insert failed");
    expect(token.scopes).toEqual(["read", "write"]);
    await expect(
      db.insert(apiTokens).values({
        userId: user.id,
        workspaceId: workspace.id,
        name: "dup",
        hash: "h".repeat(64),
        prefix: "vrt_abcdefgh",
      }),
    ).rejects.toThrow();
    await db
      .insert(agentSessions)
      .values({ tokenId: token.id, projectId: project.id, clientName: "cli" });

    const [git] = await db
      .insert(gitConnections)
      .values({
        projectId: project.id,
        provider: "github",
        repo: "acme/site",
        branch: "main",
        exportProfile: "static",
        credentialsEncrypted: new Uint8Array([1, 2, 3]),
        createdBy: user.id,
      })
      .returning();
    expect(git?.credentialsEncrypted).toEqual(new Uint8Array([1, 2, 3]));
    const [job] = await db
      .insert(exportJobs)
      .values({ projectId: project.id, profile: "static", target: "download" })
      .returning();
    expect(job).toMatchObject({ status: "queued", versionId: null, log: "" });
    await db.insert(auditLog).values({
      workspaceId: workspace.id,
      actorId: user.id,
      actorKind: "user",
      action: "export.created",
      meta: { jobId: job?.id },
    });

    await db
      .delete(users)
      .where(eq(users.id, user.id))
      .catch(() => undefined);
    await db.delete(apiTokens).where(eq(apiTokens.id, token.id));
    expect(await db.select().from(agentSessions)).toEqual([]);
    await db.delete(projects).where(eq(projects.id, project.id));
    expect(await db.select().from(gitConnections)).toEqual([]);
    expect(await db.select().from(exportJobs)).toEqual([]);
    expect(
      await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspace.id)),
    ).toHaveLength(1);
  });
});
