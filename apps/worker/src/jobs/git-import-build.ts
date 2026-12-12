import { createHash } from "node:crypto";
import {
  AssetId,
  can,
  ExternalImport,
  ImportId,
  projectDoc,
  resolveProjectRole,
  transact,
} from "@virta/schema";
import {
  applyStoredDoc,
  assets,
  docs,
  docUpdates,
  gitImports,
  loadDocState,
  lockDocUpdates,
  MAX_SOURCE_DOC_BYTES,
  projectMembersOverride,
  projects,
  storedBytes,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { GitSource, repoName } from "@virta/schema/git-import";
import { installationClient } from "@virta/schema/github-app";
import { gitBuildPayload } from "@virta/schema/queues";
import { assetStorageKey, type ObjectStorage } from "@virta/schema/storage";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import * as Y from "yjs";
import { checkout, dockerRunner, scrubLog, type BuildRunner, type Checkout } from "./git-runner";
import type { Config } from "../config";

type Row = typeof gitImports.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function authorize(db: Pick<Db, "select">, row: Row, userId: string) {
  const [access] = await db
    .select({
      workspaceId: projects.workspaceId,
      root: docs.id,
      role: workspaceMembers.role,
      override: projectMembersOverride.role,
    })
    .from(projects)
    .innerJoin(docs, and(eq(docs.ownerId, projects.id), eq(docs.kind, "project")))
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, projects.workspaceId),
        eq(workspaceMembers.userId, userId),
      ),
    )
    .leftJoin(
      projectMembersOverride,
      and(
        eq(projectMembersOverride.projectId, projects.id),
        eq(projectMembersOverride.userId, userId),
      ),
    )
    .where(and(eq(projects.id, row.projectId), isNull(projects.archivedAt)));
  const role = access && resolveProjectRole(access.role, null, access.override);
  if (!access || !role || !can(role, "connectGitAndTokens"))
    throw new Error("Git permission revoked");
  return access;
}

function asset(
  bytes: Buffer,
  kind: "script" | "style",
  workspaceId: string,
  projectId: string,
  createdBy: string,
  commit: string,
) {
  if (!bytes.length || bytes.length > 8 * 1024 * 1024 || bytes.includes(0))
    throw new Error("Invalid output size or encoding");
  new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return {
    workspaceId,
    projectId,
    createdBy,
    kind,
    name: commit + (kind === "script" ? ".js" : ".css"),
    mime: kind === "script" ? "text/javascript" : "text/css",
    size: bytes.length,
    sha256,
    storageKey: assetStorageKey(workspaceId, sha256),
  };
}

async function publish(
  tx: Tx,
  row: Row,
  actorId: string,
  actorKind: "agent" | "user",
  source: GitSource,
  outputs: (typeof assets.$inferSelect)[],
) {
  const { root } = await authorize(tx, row, actorId);
  await lockDocUpdates(tx, root);
  if ((await storedBytes(tx, root)) > MAX_SOURCE_DOC_BYTES) throw new Error("Project too large");
  const state = await loadDocState(tx, root);
  if (!state) throw new Error("Missing project");
  const doc = new Y.Doc();
  applyStoredDoc(doc, state);
  const before = Y.encodeStateVector(doc);
  const { imports } = projectDoc(doc);
  const id = ImportId.parse(row.importId);
  const existing = ExternalImport.safeParse(imports.get(id)).data;
  if (
    row.commit &&
    (existing?.kind !== "git" ||
      Object.entries(GitSource.parse(row.publishedSource)).some(
        ([key, value]) => existing[key as keyof GitSource] !== value,
      ))
  )
    throw new Error("Git import removed or changed");
  transact(doc, "system", () => {
    if (
      !row.commit ||
      existing?.kind !== "git" ||
      existing.ref !== source.ref ||
      existing.entry !== source.entry
    )
      imports.set(id, source, "system");
    for (const kind of ["esm", "css"] as const) {
      const key = ImportId.parse(kind === "esm" ? row.esmId : row.cssId);
      const old = ExternalImport.safeParse(imports.get(key)).data;
      const output = outputs.find((a) => a.kind === (kind === "esm" ? "script" : "style"));
      if (!output) {
        if (kind === "css" && row.cssAssetId) imports.delete(key, "system");
        continue;
      }
      const pin = { assetId: AssetId.parse(output.id), name: output.name, sha256: output.sha256 };
      imports.set(
        key,
        ExternalImport.parse({
          ...old,
          kind,
          ...pin,
          registers: old?.kind === "esm" ? old.registers : [],
        }),
        "system",
      );
    }
  });
  await tx.insert(docUpdates).values({
    docId: root,
    actorId,
    actorKind,
    update: Buffer.from(Y.encodeStateAsUpdate(doc, before)),
  });
  await tx.execute(sql`select pg_notify('virta_library_copy', ${root})`);
}

export async function buildGitImport(
  db: Db,
  storage: Pick<ObjectStorage, "put">,
  payload: unknown,
  config: Pick<Config, "GITHUB_APP_ID" | "GITHUB_APP_PRIVATE_KEY" | "GITHUB_API_URL">,
  fetchSource: Checkout = checkout,
  runner: BuildRunner = dockerRunner,
) {
  const { id, runId, actorId, actorKind = "user" } = gitBuildPayload.parse(payload);
  const current = and(
    eq(gitImports.id, id),
    eq(gitImports.disconnected, false),
    eq(gitImports.runId, runId),
    inArray(gitImports.status, ["queued", "running"]),
  );
  const [row] = await db
    .update(gitImports)
    .set({ status: "running", log: "Resolving Git ref" })
    .where(current)
    .returning();
  if (!row) return;
  let diagnostics = "";
  const log = (message: string) => {
    diagnostics = scrubLog(diagnostics + "\n" + message);
  };
  let stage = "Checking project access";
  try {
    const { workspaceId } = await authorize(db, row, actorId);
    if (actorId !== row.createdBy) await authorize(db, row, row.createdBy);
    const source = GitSource.parse(row.source);
    const ids = [row.esmAssetId, row.cssAssetId].filter((v): v is string => !!v);
    const cached = ids.length
      ? await db
          .select()
          .from(assets)
          .where(
            and(
              eq(assets.projectId, row.projectId),
              eq(assets.status, "ready"),
              inArray(assets.id, ids),
            ),
          )
      : [];
    stage =
      "Fetching " +
      source.ref +
      " and " +
      (source.build === "none" ? "reading " : "bundling ") +
      source.entry;
    await db.update(gitImports).set({ log: stage }).where(current);
    let token: string | undefined;
    if (row.installationRef) {
      const { GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_API_URL } = config;
      if (!GITHUB_APP_ID || !GITHUB_APP_PRIVATE_KEY)
        throw new Error("GitHub App is not configured");
      token = (
        await installationClient({ GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_API_URL }).issue(
          row.installationRef,
          repoName(source.repo).split("/")[1]!,
          { contents: "read" },
        )
      ).token;
    }
    const { commit, bundle } = await fetchSource(
      source,
      token,
      GitSource.safeParse(row.publishedSource).data?.entry === source.entry &&
        row.esmAssetId &&
        cached.length === ids.length
        ? row.commit
        : null,
      runner,
      log,
    );
    stage = "Storing " + commit;
    const additions: ReturnType<typeof asset>[] = [];
    if (bundle) {
      for (const [kind, bytes] of [
        ["script", bundle.esm],
        ["style", bundle.css],
      ] as const) {
        if (!bytes) continue;
        const item = asset(bytes, kind, workspaceId, row.projectId, actorId, commit);
        await storage.put(item.storageKey, bytes, item.mime);
        additions.push(item);
      }
    }
    stage = "Publishing " + commit;
    await db.transaction(async (tx) => {
      const [active] = await tx.select().from(gitImports).where(current).for("update");
      if (!active) return;
      const outputs = bundle ? await tx.insert(assets).values(additions).returning() : cached;
      const esm = outputs.find((a) => a.kind === "script");
      if (!esm) throw new Error("Missing ESM");
      await publish(tx, row, actorId, actorKind, source, outputs);
      await tx
        .update(gitImports)
        .set({
          status: "succeeded",
          publishedSource: source,
          commit,
          esmAssetId: esm.id,
          cssAssetId: outputs.find((a) => a.kind === "style")?.id ?? null,
          log: scrubLog(
            [
              commit,
              bundle ? "Built " + source.entry : "Cache hit",
              ...outputs.map((a) => a.name + " " + a.size + " bytes"),
            ].join("\n") + diagnostics,
          ),
        })
        .where(current);
    });
  } catch {
    await db
      .update(gitImports)
      .set({ status: "failed", log: scrubLog(stage + " failed" + diagnostics) })
      .where(current);
    throw new Error(stage + " failed");
  }
}
