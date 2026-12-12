import { can, resolveProjectRole } from "@virta/schema";
import {
  exportJobs,
  gitConnections,
  projects,
  projectMembersOverride,
  users,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { ConflictError, ForbiddenError } from "@virta/schema/errors";
import { installationClient } from "@virta/schema/github-app";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Config } from "../config";
import type { FileTree } from "@virta/export";

type Job = typeof exportJobs.$inferSelect;
type Settings = NonNullable<Job["gitSync"]>;
export type GitConfig = Pick<
  Config,
  "GITHUB_APP_ID" | "GITHUB_APP_PRIVATE_KEY" | "GITHUB_BASE_URL" | "GITHUB_API_URL"
>;
const object = z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) });
const ref = z.object({ object });
export class ExternalChanges extends ConflictError {}

export async function prepareCommit(
  client: ReturnType<typeof installationClient>,
  installation: string,
  sync: Settings,
  last: string | null,
  author: { name: string; email: string },
  files: FileTree,
  jobId: string,
) {
  const { repo, pathPrefix, branch, pullRequest, message } = sync;
  const { token } = await client.issue(installation, repo.split("/")[1]!, {
    contents: "write",
    ...(pullRequest ? { pull_requests: "write" as const } : {}),
  });
  const base = client.api + "/repos/" + repo;
  const request = <T>(path: string, schema: z.ZodType<T>, body?: unknown, method?: "PATCH") =>
    client.request(base + path, schema, token, body, method);
  const headPath = "/git/ref/heads/" + branch;
  const head = (await request(headPath, ref)).object.sha;
  if (!pullRequest && head !== last) {
    // Pin the history lookup to the exact parent used below, including on first sync.
    if (!pathPrefix) throw new ExternalChanges();
    const query = new URLSearchParams({ sha: head, path: pathPrefix, per_page: "1" });
    const [latest] = await request("/commits?" + query.toString(), z.array(object));
    if ((latest?.sha ?? null) !== last) throw new ExternalChanges();
  }
  const parent = await request("/git/commits/" + head, z.object({ tree: object }));
  // Never turn a file, symlink or submodule above the destination into a directory.
  let ancestor = parent.tree.sha;
  for (const part of pathPrefix.split("/").slice(0, -1)) {
    const listing = await request(
      "/git/trees/" + ancestor,
      z.object({
        truncated: z.literal(false),
        tree: z.array(object.extend({ path: z.string(), type: z.string() })),
      }),
    );
    const entry = listing.tree.find((item) => item.path === part);
    if (!entry) break;
    if (entry.type !== "tree") throw new ConflictError("Invalid Git folder");
    ancestor = entry.sha;
  }
  const tree = [];
  for (const [path, value] of files) {
    if (
      path.includes("\\") ||
      path
        .split("/")
        .some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")
    )
      throw new ConflictError("Unsafe export path");
    const blob =
      typeof value === "string"
        ? { content: value }
        : await request("/git/blobs", object, {
            encoding: "base64",
            content: Buffer.from(value).toString("base64"),
          });
    tree.push({ path, mode: "100644", type: "blob", ...blob });
  }
  // Build from scratch so stale files disappear, then graft just this tree onto the parent.
  const folder = await request("/git/trees", object, { tree });
  const root = pathPrefix
    ? await request("/git/trees", object, {
        base_tree: parent.tree.sha,
        tree: [{ path: pathPrefix, type: "tree", mode: "040000", sha: folder.sha }],
      })
    : folder;
  if (root.sha === parent.tree.sha) throw new ConflictError("No Git changes");
  const { sha } = await request("/git/commits", object, {
    message,
    author,
    tree: root.sha,
    parents: [head],
  });
  const web = client.web + "/" + repo;
  return async () => {
    if (pullRequest) {
      const source = "virta/" + new Date().toISOString().slice(0, 10) + "-" + jobId.slice(0, 12);
      await request("/git/refs", ref, { ref: "refs/heads/" + source, sha });
      const { number } = await request(
        "/pulls",
        z.object({ number: z.number().int().positive() }),
        { head: source, base: branch, title: message.split("\n")[0]?.slice(0, 240), body: message },
      );
      return { gitSync: { ...sync, sha, number }, resultRef: web + "/pull/" + number };
    }
    if ((await request(headPath, ref)).object.sha !== head) throw new ExternalChanges();
    try {
      await request("/git/refs/heads/" + branch, ref, { sha, force: false }, "PATCH");
    } catch (error) {
      // A concurrent push can win after the last read. Never retry a write with an unknown outcome.
      const current = (await request(headPath, ref)).object.sha;
      if (current === head) throw error;
      if (current !== sha) throw new ExternalChanges();
    }
    return { gitSync: { ...sync, sha }, resultRef: web + "/commit/" + sha };
  };
}

export async function syncGit(db: Db, job: Job, files: FileTree, config?: GitConfig) {
  const sync = job.gitSync;
  if (!sync || !config?.GITHUB_APP_ID || !config.GITHUB_APP_PRIVATE_KEY)
    throw new ConflictError("Git unavailable");
  const { actorId, connectionId, repo, branch, pathPrefix } = sync;
  const scope = and(
    eq(gitConnections.id, connectionId),
    sync.automatic ? eq(gitConnections.autoSync, true) : undefined,
    eq(gitConnections.projectId, job.projectId),
    eq(gitConnections.provider, "github"),
    eq(gitConnections.repo, repo),
    eq(gitConnections.branch, branch),
    eq(gitConnections.pathPrefix, pathPrefix),
    eq(gitConnections.exportProfile, job.profile),
  );
  const [connection] = await db.select().from(gitConnections).where(scope);
  if (!connection?.installationRef) throw new ConflictError();
  const [actor] = await db
    .select({
      name: users.name,
      email: users.email,
      role: workspaceMembers.role,
      override: projectMembersOverride.role,
    })
    .from(projects)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, projects.workspaceId),
        eq(workspaceMembers.userId, actorId),
      ),
    )
    .innerJoin(users, eq(users.id, actorId))
    .leftJoin(
      projectMembersOverride,
      and(
        eq(projectMembersOverride.projectId, projects.id),
        eq(projectMembersOverride.userId, actorId),
      ),
    )
    .where(and(eq(projects.id, job.projectId), isNull(projects.archivedAt)));
  const role = actor && resolveProjectRole(actor.role, null, actor.override);
  if (!actor || !role || !can(role, "connectGitAndTokens")) throw new ForbiddenError();
  const client = installationClient({
    ...config,
    GITHUB_APP_ID: config.GITHUB_APP_ID,
    GITHUB_APP_PRIVATE_KEY: config.GITHUB_APP_PRIVATE_KEY,
  });
  const publish = await prepareCommit(
    client,
    connection.installationRef,
    sync,
    connection.lastSyncedSha,
    { name: actor.name, email: actor.email },
    files,
    job.id,
  );
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(gitConnections).where(scope).for("update");
    if (
      !current ||
      current.installationRef !== connection.installationRef ||
      current.lastSyncedSha !== connection.lastSyncedSha
    )
      throw new ConflictError();
    const [active] = await tx
      .select()
      .from(exportJobs)
      .where(and(eq(exportJobs.id, job.id), eq(exportJobs.status, "running")))
      .for("update");
    if (!active) return;
    const result = await publish();
    if (!sync.pullRequest)
      await tx.update(gitConnections).set({ lastSyncedSha: result.gitSync.sha }).where(scope);
    await tx
      .update(exportJobs)
      .set({ ...result, status: "succeeded", log: active.log + "\nready" })
      .where(eq(exportJobs.id, job.id));
  });
}
