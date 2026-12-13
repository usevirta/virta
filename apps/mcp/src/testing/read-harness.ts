import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { loadConfig } from "@virta/collab/config";
import { createPersistence } from "@virta/collab/persistence";
import { createCollabServer, type CollabServer } from "@virta/collab/server";
import { startTestAccess } from "@virta/collab/testing/test-access";
import { startTestLocks } from "@virta/collab/testing/test-locks";
import {
  AssetId,
  addBoard,
  addNode,
  addPage,
  BoardId,
  componentSourceDocId,
  createComponent,
  createComponentSourceDoc,
  createPageSourceDoc,
  createProjectDoc,
  CURRENT_SCHEMA_VERSION,
  DocId,
  MCP_SCOPES,
  newId,
  NodeId,
  PageId,
  projectDoc,
  Vid,
  type McpScope,
  type Node,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  apiTokens,
  createDb,
  docCheckpoints,
  docs,
  docUpdates,
  libraries,
  libraryVersions,
  libraryVersionSources,
  projectLibraryLinks,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { addImport, createFlow, createSnapshot } from "@virta/schema/ops";
import { createCollection, createVariable } from "@virta/tokens";
import { Redis } from "ioredis";
import postgres from "postgres";
import * as Y from "yjs";
import { createBearerAuthenticate } from "../auth";
import { registerResources } from "../resources";
import { createServer, MCP_PATH } from "../server";
import { AgentSessions } from "../session/agent-session";
import { AgentCollabClient } from "../session/collab-client";
import { CallRateLimiter } from "../session/rate-limit";
import { registerReadTools } from "../tools/read";
import { MAX_SOURCE_DOC_BYTES } from "../tools/read/sources";
import { ToolRegistry, type McpActor } from "../tools/registry";
import { registerAssetTools } from "../tools/write/asset";
import { registerBoardWrites } from "../tools/write/board";
import { registerCommentWrites } from "../tools/write/comment";
import { registerComponentWrites } from "../tools/write/component";
import { registerExport } from "../tools/write/export";
import { registerFlowWrites } from "../tools/write/flow";
import { registerFrameWrites } from "../tools/write/frame";
import { registerGit } from "../tools/write/git";
import { registerLibraryWrites } from "../tools/write/library";
import { registerNodeWrites } from "../tools/write/node";
import { registerPageTools } from "../tools/write/page";
import { registerPageStructure } from "../tools/write/page-structure";
import { registerProjectWrites } from "../tools/write/project";
import { registerSnapshotWrites } from "../tools/write/snapshot";
import { registerTokenWrites } from "../tools/write/tokens";
import { registerVersionWrites } from "../tools/write/version";
import { registerWireframeWrites } from "../tools/write/wireframe";
import type { LockRegistry } from "@virta/schema/lock-registry";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

/*
 * A real stack for the read tools and resources: Postgres (a fresh database), Redis, the collab
 * server with persistence, agent sessions, and the MCP HTTP server, driven with the SDK client.
 * The seeded project has two boards' worth of content, pages with sources, a snapshot, tokens,
 * a component, and a global library linked at an older version than its latest.
 */

const root = resolve(import.meta.dirname, "../../../..");
const AGENT_TOKEN = "agent-token-for-mcp-read-integration-tests";
const SERVICE_TOKEN = "service-token-for-mcp-read-integration-tests";
const WEB_URL = "http://localhost:5180";

const node = (fields: Record<string, unknown>): Node =>
  ({ rotation: 0, locked: false, ...fields }) as Node;

export type Seeded = {
  workspace: string;
  user: string;
  project: string;
  projectDoc: string;
  board: string;
  emptyBoard: string;
  frames: { left: string; right: string };
  sticky: string;
  text: string;
  page: string;
  pageSourceDoc: string;
  hugePage: string;
  hugeSourceDoc: string;
  pageHtml: string;
  snapshot: string;
  recordedSnapshot: string;
  flow: string;
  collection: string;
  variables: string[];
  component: string;
  componentTemplate: string;
  library: string;
  libraryComponents: { v1: string; v2: string };
  otherProject: string;
  otherBoard: string;
  otherComponent: string;
  otherLibrary: string;
  longText: string;
};

/** Values a recorded snapshot holds that no read may return. */
export const SNAPSHOT_SECRETS = {
  email: "ada.lovelace@example.com",
  plan: "premium-plan-secret",
  date: "1985-04-12",
  storage: "sk-live-storage-secret",
  query: "token=query-secret",
  code: "localStorage.setItem('k', 'eval-secret')",
  unknown: "future-field-secret",
} as const;

/** The template every component of library version `n` was published with. */
export const libraryTemplate = (n: number) =>
  `<article class="card v${String(n)}"><slot></slot></article>`;

export type ReadHarness = {
  locks: LockRegistry;
  db: Db;
  seeded: Seeded;
  /** The collab connections of the agent sessions started so far. */
  collabClients: AgentCollabClient[];
  /** Read calls counted against the reader credential in the current rate window. */
  readerCalls: () => Promise<number>;
  wireframeSession: () => ReturnType<AgentSessions["forProject"]>;
  tools: ReturnType<ToolRegistry["list"]>;
  callAsEditor: (name: string, args: unknown) => ReturnType<ToolRegistry["call"]>;
  connect: (token?: string) => Promise<Client>;
  endSessions: () => Promise<void>;
  close: () => Promise<void>;
};

/** Bearer tokens the test server accepts, and the scopes each grants. */
export const TOKENS = {
  allScopes: "all-scopes-token",
  exporter: "export-only",
  designer: "design-tools",
  reader: "reader-token",
  writer: "write-only-token",
  writerWithoutLock: "read-write-token",
  editor: "page-editor-token",
  wireframe: "wireframe-editor-token",
  publisher: "publisher-token",
  /** Claims the workspace for a user who is not (or no longer) a member of it. */
  outsider: "outsider-token",
} as const;

async function insertState(db: Db, docId: string, doc: Y.Doc): Promise<void> {
  await db.insert(docCheckpoints).values({
    docId,
    state: Buffer.from(Y.encodeStateAsUpdate(doc)),
    uptoUpdateId: 0n,
  });
}

/** Builds and stores the main project's document; returns the ids the tests look for. */
function buildProject(
  project: ProjectDocAccessor,
  pageSourceDocId: string,
  hugeSourceDocId: string,
) {
  const board = BoardId.parse(newId());
  const emptyBoard = BoardId.parse(newId());
  addBoard(
    project,
    { id: board, name: "Main", order: 0, nodes: {}, flows: {}, startingPoints: {} },
    "system",
  );
  addBoard(
    project,
    { id: emptyBoard, name: "Scratch", order: 1, nodes: {}, flows: {}, startingPoints: {} },
    "system",
  );
  const page = PageId.parse(newId());
  addPage(
    project,
    {
      id: page,
      origin: {
        wireframeSectionId: NodeId.parse(newId()),
        proposalId: "first",
        screenKey: "home",
        generatedAt: "2026-01-01T00:00:00Z",
        detached: false,
      },
      name: "Home",
      sourceDocId: DocId.parse(pageSourceDocId),
      meta: { title: "Welcome", tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: false,
    },
    "system",
  );
  const snapshot = createSnapshot(project, { pageId: page, name: "Menu open" });
  if (!snapshot) throw new Error("snapshot not created");
  const field = (vid: string) => ({ vid: Vid.parse(vid) });
  const recorded = createSnapshot(project, {
    pageId: page,
    name: "Signed in",
    actions: [
      { t: "click", target: field("abcd1234") },
      { t: "type", target: field("abcd1234"), text: SNAPSHOT_SECRETS.email, replace: true },
      { t: "press", key: "q" },
      { t: "press", key: "Enter" },
      { t: "select", target: field("efgh5678"), values: [SNAPSHOT_SECRETS.plan] },
      { t: "setValue", target: field("efgh5678"), value: SNAPSHOT_SECRETS.date },
      { t: "setStorage", area: "local", key: "session", value: SNAPSHOT_SECRETS.storage },
      { t: "navigate", query: SNAPSHOT_SECRETS.query },
      { t: "eval", code: SNAPSHOT_SECRETS.code },
      { t: "futureAction", payload: SNAPSHOT_SECRETS.unknown },
    ],
  });
  if (!recorded) throw new Error("recorded snapshot not created");
  // A page whose stored source is over the size a read opens.
  const hugePage = PageId.parse(newId());
  addPage(
    project,
    {
      id: hugePage,
      name: "Huge",
      sourceDocId: DocId.parse(hugeSourceDocId),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: false,
    },
    "system",
  );
  const left = NodeId.parse(newId());
  const right = NodeId.parse(newId());
  const frame = (id: string, x: number, snapshotId: string | null) =>
    node({
      id,
      type: "frame",
      x,
      y: 0,
      w: 1280,
      h: 800,
      pageId: page,
      snapshotId,
      viewport: { breakpointId: "desktop", width: 1280, height: "auto" },
      clip: true,
    });
  addNode(project, board, frame(left, 0, null), "system");
  addNode(project, board, frame(right, 2000, snapshot.id), "system");
  const sticky = NodeId.parse(newId());
  const longText = "note ".repeat(600);
  addNode(
    project,
    board,
    node({
      id: sticky,
      type: "sticky",
      x: 100,
      y: 1000,
      w: 200,
      h: 200,
      text: longText,
      color: "#ffe066",
    }),
    "system",
  );
  const text = NodeId.parse(newId());
  addNode(
    project,
    board,
    node({
      id: text,
      type: "text",
      x: 5000,
      y: 5000,
      w: 300,
      h: 40,
      text: "Far away",
      fontSize: 24,
      align: "left",
    }),
    "system",
  );
  const flow = createFlow(project, board, {
    from: { frameId: left, vid: Vid.parse("abcd1234") },
    to: { frameId: right },
  });
  if (!flow) throw new Error("flow not created");
  const { collectionId, modeId } = createCollection(project, { name: "Colors" }, "system");
  const variables = [
    "color/brand/primary",
    "color/brand/accent",
    "color/text",
    "color/bg",
    "color/line",
  ].map(
    (name, index) =>
      createVariable(
        project,
        collectionId,
        { name, type: "color", values: { [modeId]: `#00000${String(index)}` } },
        "system",
      ).id,
  );
  return {
    board,
    emptyBoard,
    page,
    hugePage,
    snapshot: snapshot.id,
    recordedSnapshot: recorded.id,
    frames: { left, right },
    sticky,
    text,
    flow,
    collection: collectionId,
    variables,
    longText,
  };
}

/** A library document holding `tags` as components of prefix `acme`. */
function libraryDoc(tags: string[]): { doc: Y.Doc; ids: string[] } {
  const doc = createProjectDoc(
    {
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
      libraryPrefix: "acme",
    },
    "system",
  );
  const ids = tags.map((tag) => {
    const id = newId<"ComponentId">();
    const created = createComponent(
      projectDoc(doc),
      { id, tag, name: tag.replace("acme-", ""), category: "Cards" },
      {},
      "system",
    );
    if (!created.ok) throw new Error(`component ${tag} not created: ${created.error}`);
    return id;
  });
  return { doc, ids };
}

export async function startReadHarness(
  redisDb: number,
  apiRequest: typeof fetch = fetch,
): Promise<ReadHarness> {
  process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
  const adminUrl = process.env["DATABASE_URL"] ?? "";
  const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${dbName}`;
  const redisUrl = new URL(process.env["REDIS_URL"] ?? "");
  redisUrl.pathname = `/${String(redisDb)}`;

  const admin = postgres(adminUrl, { max: 1 });
  await admin.unsafe(`CREATE DATABASE "${dbName}"`);
  execFileSync("pnpm", ["db:migrate"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: testUrl.toString() },
  });
  const db = createDb(testUrl.toString());
  const redis = new Redis(redisUrl.toString());
  await redis.flushdb();

  const user = randomUUID();
  const workspace = randomUUID();
  const otherWorkspace = randomUUID();
  await db.insert(users).values({ id: user, email: `${user}@example.com`, name: "Ada" });
  await db.insert(workspaces).values([
    { id: workspace, name: "Studio", slug: `studio-${workspace}` },
    { id: otherWorkspace, name: "Elsewhere", slug: `elsewhere-${otherWorkspace}` },
  ]);
  // The user is in both workspaces; a credential still only reaches its own.
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace, userId: user, role: "editor" },
    { workspaceId: otherWorkspace, userId: user, role: "admin" },
  ]);

  const project = randomUUID();
  const otherProject = randomUUID();
  await db.insert(projects).values([
    { id: project, workspaceId: workspace, name: "Site", slug: "site", createdBy: user },
    {
      id: otherProject,
      workspaceId: otherWorkspace,
      name: "Secret",
      slug: "secret",
      createdBy: user,
    },
  ]);
  const settings = {
    breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
    defaultBreakpointId: "desktop",
    visualEditor: { writeTailwind: false },
  };
  const projectDocId = randomUUID();
  const otherProjectDocId = randomUUID();
  await db.insert(docs).values([
    { id: projectDocId, kind: "project", ownerId: project, schemaVersion: CURRENT_SCHEMA_VERSION },
    {
      id: otherProjectDocId,
      kind: "project",
      ownerId: otherProject,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    },
  ]);

  // The main project: boards, a page with sources, a snapshot, a flow, tokens and a component.
  const mainDoc = createProjectDoc({ settings, libraryPrefix: "site" }, "system");
  const main = projectDoc(mainDoc);
  addImport(main, {
    kind: "css",
    name: "reset.css",
    assetId: AssetId.parse(randomUUID()),
    sha256: "a".repeat(64),
  });
  const pageSourceDocId = randomUUID();
  const hugeSourceDocId = randomUUID();
  const built = buildProject(main, pageSourceDocId, hugeSourceDocId);
  const component = newId<"ComponentId">();
  const created = createComponent(
    main,
    {
      id: component,
      tag: "site-button",
      name: "Button",
      category: "Actions",
      props: [{ name: "label", type: "string" }],
    },
    {},
    "system",
  );
  if (!created.ok) throw new Error(`component not created: ${created.error}`);
  const pageHtml = '<main data-vid="abcd1234"><h1 data-vid="efgh5678">Hello</h1></main>';
  const componentTemplate = '<button class="btn"><slot></slot></button>';
  await insertState(db, projectDocId, mainDoc);
  await db.insert(docs).values({
    id: pageSourceDocId,
    kind: "page",
    ownerId: project,
    parentDocId: projectDocId,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  });
  await insertState(
    db,
    pageSourceDocId,
    createPageSourceDoc({ html: pageHtml, css: "h1 { color: var(--color-text); }" }, "system"),
  );
  await db.insert(docs).values({
    id: hugeSourceDocId,
    kind: "page",
    ownerId: project,
    parentDocId: projectDocId,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  });
  // Never opened: the size check refuses it first, so the bytes need not be a valid update.
  await db.insert(docUpdates).values({
    docId: hugeSourceDocId,
    update: Buffer.alloc(MAX_SOURCE_DOC_BYTES + 1),
    actorKind: "user",
  });
  const componentDocId = componentSourceDocId(projectDocId, component);
  await db.insert(docs).values({
    id: componentDocId,
    kind: "component",
    ownerId: project,
    parentDocId: projectDocId,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  });
  await insertState(
    db,
    componentDocId,
    createComponentSourceDoc(
      { template: componentTemplate, css: ".btn { padding: 4px; }" },
      "system",
    ),
  );
  const otherDoc = createProjectDoc({ settings, libraryPrefix: "sec" }, "system");
  const other = projectDoc(otherDoc);
  const otherBoard = newId<"BoardId">();
  addBoard(
    other,
    { id: otherBoard, name: "Private", order: 0, nodes: {}, flows: {}, startingPoints: {} },
    "system",
  );
  const { collectionId, modeId } = createCollection(other, { name: "Private" }, "system");
  createVariable(
    other,
    collectionId,
    { name: "private/ink", type: "color", values: { [modeId]: "#222222" } },
    "system",
  );
  const otherComponent = newId<"ComponentId">();
  const privateComponent = createComponent(
    other,
    { id: otherComponent, tag: "sec-private", name: "Private" },
    {},
    "system",
  );
  if (!privateComponent.ok) throw new Error(privateComponent.error);
  await insertState(db, otherProjectDocId, otherDoc);

  // A global library published twice; the project stays on version 1.
  const library = randomUUID();
  const libraryDocId = randomUUID();
  await db.insert(docs).values({
    id: libraryDocId,
    kind: "library",
    ownerId: library,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  });
  await db.insert(libraries).values({
    id: library,
    scope: "workspace",
    workspaceId: workspace,
    name: "Acme UI",
    docId: libraryDocId,
  });
  const v1 = libraryDoc(["acme-card"]);
  const v2 = libraryDoc(["acme-card", "acme-badge"]);
  const versionIds: string[] = [];
  for (const [index, version] of [v1, v2].entries()) {
    const [checkpoint] = await db
      .insert(docCheckpoints)
      .values({
        docId: libraryDocId,
        state: Buffer.from(Y.encodeStateAsUpdate(version.doc)),
        uptoUpdateId: 0n,
      })
      .returning({ id: docCheckpoints.id });
    if (!checkpoint) throw new Error("checkpoint not inserted");
    const [row] = await db
      .insert(libraryVersions)
      .values({
        libraryId: library,
        number: index + 1,
        publishedBy: user,
        docCheckpointId: checkpoint.id,
      })
      .returning({ id: libraryVersions.id });
    if (!row) throw new Error("version not inserted");
    versionIds.push(row.id);
    // Each version holds its components' sources as they were when it was published.
    for (const componentId of version.ids) {
      const [source] = await db
        .insert(docCheckpoints)
        .values({
          docId: libraryDocId,
          state: Buffer.from(
            Y.encodeStateAsUpdate(
              createComponentSourceDoc({ template: libraryTemplate(index + 1) }, "system"),
            ),
          ),
          uptoUpdateId: 0n,
        })
        .returning({ id: docCheckpoints.id });
      if (!source) throw new Error("source checkpoint not inserted");
      await db
        .insert(libraryVersionSources)
        .values({ versionId: row.id, componentId, docCheckpointId: source.id });
    }
  }
  await db
    .insert(projectLibraryLinks)
    .values({ projectId: project, libraryId: library, pinnedVersionId: versionIds[0] ?? null });
  // A library of the other workspace.
  const otherLibrary = randomUUID();
  const otherLibraryDocId = randomUUID();
  await db.insert(docs).values({ id: otherLibraryDocId, kind: "library", ownerId: otherLibrary });
  await db.insert(libraries).values({
    id: otherLibrary,
    scope: "workspace",
    workspaceId: otherWorkspace,
    name: "Hidden UI",
    docId: otherLibraryDocId,
  });

  // Credentials: agent sessions reference their API token.
  const credentials: Record<string, McpActor> = {};
  for (const [token, scopes] of [
    [TOKENS.allScopes, [...MCP_SCOPES]],
    [TOKENS.wireframe, ["read", "write", "lock", "wireframe"]],
    [TOKENS.editor, ["read", "write", "lock", "comment"]],
    [TOKENS.publisher, ["read", "export", "git"]],
    [TOKENS.reader, ["read"]],
    [TOKENS.exporter, ["read", "export"]],
    [TOKENS.designer, ["read", "write", "lock"]],
    [TOKENS.writer, ["write"]],
    [TOKENS.writerWithoutLock, ["read", "write"]],
  ] as [string, McpScope[]][]) {
    const id = randomUUID();
    await db.insert(apiTokens).values({
      id,
      userId: user,
      workspaceId: workspace,
      name: "Studio client",
      scopes,
      hash: `hash-${id}`,
    });
    credentials[token] = {
      userId: user,
      workspaceId: workspace,
      scopes,
      credentialId: id,
      credentialKind: "api_token",
      clientName: "Studio client",
    };
  }

  // As if the membership ended after the credential was checked.
  credentials[TOKENS.outsider] = {
    userId: randomUUID(),
    workspaceId: workspace,
    scopes: ["read", "write"],
    credentialId: randomUUID(),
    credentialKind: "api_token",
    clientName: "Studio client",
  };

  const { collabClients, sessions, testLocks, limiter, stop } = await startToolSessions(
    db,
    redis,
    testUrl.toString(),
    redisUrl.toString(),
  );
  const api = { db, apiUrl: "https://assets.test", request: apiRequest };
  const registry = registerResources(
    registerReadTools(new ToolRegistry({ sessions, limiter }), api),
    { db },
  );
  registerBoardWrites(registry, { db });
  registerSnapshotWrites(registry, api);
  registerProjectWrites(registry, { db });
  registerNodeWrites(registry, { db });
  registerFrameWrites(registry, { db });
  registerFlowWrites(registry, { db });
  registerComponentWrites(registry, api);
  registerTokenWrites(registry, { db });
  registerAssetTools(registry, api);
  registerLibraryWrites(registry, api);
  registerExport(registry, api);
  registerGit(registry, api);
  registerVersionWrites(registry, api);
  registerWireframeWrites(registry, { db });
  registerCommentWrites(registry, api);
  registerPageStructure(registry, db);
  registerPageTools(registry, { db });
  const authenticate = createBearerAuthenticate({
    resource: "https://mcp.test",
    verifier: {
      verify: (token) => {
        const actor = credentials[token];
        return Promise.resolve(
          actor ? { ...actor, scopes: [...actor.scopes], kind: "api_token", role: "editor" } : null,
        );
      },
    },
  });
  const server: Server = createServer({
    registry,
    authenticate: (req) => {
      const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
      return credentials[token] ? authenticate(req) : Promise.resolve(null);
    },
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const clients: Client[] = [];

  return {
    db,
    collabClients,
    locks: testLocks.registry,
    readerCalls: async () =>
      Number(
        (await redis.get(
          `ratelimit:mcp:credential:read:${credentials[TOKENS.reader]?.credentialId ?? ""}`,
        )) ?? 0,
      ),
    seeded: {
      workspace,
      user,
      project,
      projectDoc: projectDocId,
      ...built,
      pageSourceDoc: pageSourceDocId,
      hugeSourceDoc: hugeSourceDocId,
      pageHtml,
      component,
      componentTemplate,
      library,
      libraryComponents: { v1: v1.ids[0] ?? "", v2: v2.ids[1] ?? "" },
      otherProject,
      otherBoard,
      otherComponent,
      otherLibrary,
    },
    wireframeSession: () => sessions.forProject(credentials[TOKENS.wireframe]!, project),
    tools: registry.list(),
    callAsEditor: (name, args) => registry.call(name, args, credentials[TOKENS.editor] ?? null),
    connect: async (token = TOKENS.reader) => {
      const client = new Client({ name: "read-tests", version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${base}${MCP_PATH}`), {
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        }),
      );
      clients.push(client);
      return client;
    },
    endSessions: () => sessions.closeAll(),
    close: async () => {
      await Promise.allSettled(clients.map((client) => client.close()));
      await new Promise((done) => server.close(done));
      await stop();
      await db.$client.end();
      await redis.flushdb();
      redis.disconnect();
      await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      await admin.end();
    },
  };
}

async function startToolSessions(db: Db, redis: Redis, testUrl: string, redisUrl: string) {
  const config = loadConfig({
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: testUrl,
    REDIS_URL: redisUrl,
    WEB_URL,
    SESSION_COOKIE_SECURE: "false",
    COLLAB_SERVICE_TOKEN: SERVICE_TOKEN,
    COLLAB_AGENT_TOKEN: AGENT_TOKEN,
  });
  const testLocks = await startTestLocks(redis);
  const testAccess = await startTestAccess(redis, { config, db, locks: testLocks.locks });
  const persistence = createPersistence({
    db,
    flushIntervalMs: 50,
    flushMaxUpdates: 100,
    log: () => undefined,
  });
  const collab: CollabServer = createCollabServer({
    config,
    db,
    redis,
    locks: testLocks.locks,
    access: testAccess.access,
    extensions: [persistence],
    refuseOnArrival: (data) => persistence.refusal(data),
  });
  const { port: collabPort } = await collab.listen(0, "127.0.0.1");
  const collabClients: AgentCollabClient[] = [];
  const sessions = new AgentSessions({
    db,
    locks: testLocks.registry,
    redis,
    redisPrefix: config.REDIS_KEY_PREFIX,
    collab: { url: `ws://127.0.0.1:${String(collabPort)}`, agentToken: AGENT_TOKEN },
    connect: async (options) => {
      const client = await AgentCollabClient.connect(options);
      collabClients.push(client);
      return client;
    },
  });
  const limiter = new CallRateLimiter(redis, () => undefined);

  return {
    sessions,
    collabClients,
    testLocks,
    limiter,
    flush: () => persistence.flushAll(),
    stop: async () => {
      await sessions.closeAll();
      await collab.close();
      await testAccess.stop();
      await testLocks.stop();
    },
  };
}

export async function startLibraryTools(
  db: Db,
  redis: Redis,
  testUrl: string,
  redisUrl: string,
  apiUrl: string,
) {
  const stack = await startToolSessions(db, redis, testUrl, redisUrl);
  const api = { db, apiUrl };
  const registry = registerReadTools(new ToolRegistry(stack), api);
  registerComponentWrites(registry, api);
  registerAssetTools(registry, api);
  registerTokenWrites(registry, api);
  registerLibraryWrites(registry, api);
  return { registry, flush: stack.flush, stop: stack.stop };
}
