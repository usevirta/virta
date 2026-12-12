import { randomUUID } from "node:crypto";
import {
  addPage,
  createPageSourceDoc,
  pageSourceToJSON,
  DocId,
  NodeId,
  PageId,
  SnapshotId,
  Vid,
  type ProjectRole,
} from "@virta/schema";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import {
  type Db,
  loadDocState,
  storedBytes,
  MAX_SOURCE_DOC_BYTES,
  docs,
  docCheckpoints,
} from "@virta/schema/db";
import { ConflictError } from "@virta/schema/errors";
import {
  MAX_COORD,
  MAX_SIZE,
  createBoard,
  createConnector,
  createStartingPoint,
  readZOrder,
  subtree,
} from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import { Doc, applyUpdate, encodeStateAsUpdate } from "yjs";
import { z } from "zod";
import { ToolRegistry, type McpActor } from "../registry";
import { registerBoardWrites } from "./board";
import { registerFlowWrites } from "./flow";
import { registerNodeWrites } from "./node";
import { registerPageStructure, removePage } from "./page-structure";
import { registerProjectWrites } from "./project";
import { registerSnapshotWrites } from "./snapshot";
import type { AgentSessions } from "../../session/agent-session";

vi.mock("@virta/schema/agent-sessions", () => ({ findLiveAgentSession: vi.fn() }));
vi.mock(import("@virta/schema/db"), async (importOriginal) => ({
  ...(await importOriginal()),
  loadDocState: vi.fn(),
  lockDocUpdates: vi.fn(),
  storedBytes: vi.fn(),
}));
const first = frame("frame0000001");
const second = frame("frame0000002", { x: 500 });
function setup(html = "home") {
  const sourceId = DocId.parse(randomUUID());
  const source = createPageSourceDoc(
    { html, css: "body{}", js: "init()", managedCss: "a{}" },
    "system",
  );
  const project = projectWith([first, second]);
  addPage(
    project,
    {
      id: first.pageId,
      name: "Home",
      kind: "screen",
      deterministic: true,
      meta: { tags: [] },
      datasets: {},
      attachments: [],
      sourceDocId: sourceId,
    },
    "system",
  );
  const actor: McpActor = {
    userId: randomUUID(),
    workspaceId: randomUUID(),
    credentialKind: "api_token",
    credentialId: randomUUID(),
    scopes: ["write"],
    clientName: "Studio",
  };
  const projectId = randomUUID();
  const agent = {
    workspaceId: actor.workspaceId,
    id: randomUUID(),
    projectId,
    rootDocId: randomUUID(),
    audit: vi.fn(),
    project: () => project,
    read: (_: string, read: (doc: Doc) => unknown) => read(source),
    lock: vi.fn(),
    unlock: vi.fn(),
    heldLocks: () => [],
    transact: (_: string, edit: (doc: Doc) => void) =>
      project.doc.transact(() => edit(project.doc), "agent"),
  };
  const sessions = { forProject: vi.fn().mockResolvedValue(agent) };
  const registry = new ToolRegistry({ sessions: sessions as unknown as AgentSessions });
  const records = new Map<string, Uint8Array>([[sourceId, encodeStateAsUpdate(source)]]);
  const remove = vi.fn(() => records.delete(sourceId));
  const database = {
    transaction: async (run: (tx: Db) => Promise<unknown>) => run(db),
    select: () => ({ from: () => ({ where: () => [{ id: sourceId }] }) }),
    insert: vi.fn((table: unknown) => ({
      values: (row: { id: string; docId: string; state: Uint8Array }) => {
        if (table === docs) records.set(row.id, new Uint8Array());
        if (table === docCheckpoints) records.set(row.docId, row.state);
      },
    })),
    delete: vi.fn(() => ({ where: remove })),
  };
  const db = database as unknown as Db;
  vi.mocked(storedBytes).mockResolvedValue(100);
  const persisted = () => ({
    kind: "project" as const,
    schemaVersion: 14,
    checkpoint: encodeStateAsUpdate(project.doc),
    checkpointUptoUpdateId: 0n,
    updates: [],
    lastUpdateId: 0n,
  });
  vi.mocked(loadDocState).mockImplementation(() => Promise.resolve(persisted()));
  const replay = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      Promise.resolve(Response.json({ repairs: [], failedActionIndex: null })),
    );
  registerSnapshotWrites(registry, { db, apiUrl: "https://api.test", request: replay });
  registerBoardWrites(registry, { db });
  registerNodeWrites(registry, { db });
  registerFlowWrites(registry, { db });
  registerPageStructure(registry, db);
  registerProjectWrites(registry, { db });
  const role = (projectRole: ProjectRole, write = true) =>
    vi.mocked(findLiveAgentSession).mockResolvedValue({
      id: agent.id,
      projectId,
      libraryId: null,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      userName: "Editor",
      clientName: "Studio",
      role: "editor",
      projectRole,
      scopes: write ? ["read", "write"] : ["read"],
    });
  role("editor");
  const call = async (name: string, args: Record<string, unknown>) =>
    (await registry.call(name, { projectId, ...args }, actor)).structuredContent;
  return {
    project,
    replay,
    call,
    role,
    actor,
    source,
    sourceId,
    records,
    remove,
    database,
    persisted,
    nodes: project.boards.at(BOARD)?.record("nodes"),
  };
}

const boardId = BOARD;
const pageId = first.pageId;
const nodeIds = [first.id, second.id];
const writes: [string, Record<string, unknown>][] = [
  ["board.create", {}],
  ["board.update", { boardId, name: "Renamed" }],
  ["board.delete", { boardId, force: true }],
  ["node.duplicate", { boardId, nodeIds }],
  ["node.group", { boardId, nodeIds, action: "group" }],
  ["node.reorder", { boardId, nodeId: first.id, to: "front" }],
  ["startingPoint.update", { boardId, op: "create", frameId: first.id }],
  ["page.updateMeta", { pageId, name: "Changed" }],
  ["page.setDatasets", { pageId, datasets: { sample: {} } }],
  ["page.detach", { pageId, assetId: randomUUID() }],
  ["page.duplicate", { pageId }],
  ["page.delete", { pageId, force: true }],
  ["project.setSettings", { writeTailwind: true }],
  ["breakpoint.update", { op: "add", name: "Phone", width: 390 }],
];
for (const access of ["admin", "editor", "guest-edit"] as const) {
  it.each(writes)(`allows ${access} to use %s`, async (tool, args) => {
    const { project, call, role } = setup();
    createBoard(project);
    role(access);
    expect(await call(tool, args)).not.toHaveProperty("code");
  });
}
it.each(writes)(
  "denies %s without changing either document or source storage",
  async (tool, args) => {
    const { project, call, role, actor, source, records, database } = setup();
    const snapshot = () => [
      encodeStateAsUpdate(project.doc),
      encodeStateAsUpdate(source),
      structuredClone(records),
    ];
    const denied = async () => {
      const before = snapshot();
      expect(await call(tool, args)).toMatchObject({ code: "forbidden" });
      expect(snapshot()).toEqual(before);
      expect(database.insert).not.toHaveBeenCalled();
      expect(database.delete).not.toHaveBeenCalled();
    };
    for (const access of ["viewer", "guest-comment", "guest-view"] as const) {
      role(access);
      await denied();
    }
    role("editor");
    expect(await call("board.create", {})).toHaveProperty("boardId");
    role("viewer");
    await denied();
    role("editor", false);
    await denied();
    role("editor");
    actor.scopes = ["read"];
    await denied();
  },
);

it("waits for the persisted deletion even when an older checkpoint lacks the page", async () => {
  const { call, records, remove, persisted } = setup();
  const old = persisted();
  vi.mocked(loadDocState)
    .mockResolvedValueOnce({ ...old, checkpoint: null })
    .mockResolvedValueOnce(old)
    .mockImplementationOnce(() => {
      expect(remove).not.toHaveBeenCalled();
      return Promise.resolve(persisted());
    });
  expect(await call("page.delete", { pageId, force: true })).toMatchObject({ deleted: true });
  expect(records.size).toBe(0);
});
it("retries cleanup after a failed delete without removing the page twice", async () => {
  const { call, project, records, remove } = setup();
  remove.mockImplementationOnce(() => {
    throw new ConflictError("storage unavailable");
  });
  expect(await call("page.delete", { pageId, force: true })).toMatchObject({ code: "conflict" });
  expect(project.pages.has(pageId)).toBe(false);
  expect(records.size).toBe(1);
  expect(await call("page.delete", { pageId })).toMatchObject({ deleted: true });
  expect(records.size).toBe(0);
});
it("keeps a source referenced by another page", async () => {
  const { call, project, records } = setup();
  addPage(project, { ...project.pages.get(pageId)!, id: PageId.parse("page00000002") }, "user");
  expect(await call("page.delete", { pageId, force: true })).toMatchObject({ deleted: true });
  expect(records.size).toBe(1);
});
it("rejects out-of-bounds page duplicate frames before inserting a source", async () => {
  const { call, database } = setup();
  for (const frame of [
    { boardId, x: MAX_COORD + 1, y: 0 },
    { boardId, x: 0, y: -MAX_COORD - 1 },
  ]) {
    expect(await call("page.duplicate", { pageId, frame })).toMatchObject({ code: "validation" });
  }
  expect(database.insert).not.toHaveBeenCalled();
});
it("copies complete live fields past the read response limit", async () => {
  const { call, source, records, project } = setup("x".repeat(512 * 1024));
  source.getText("html").insert(512 * 1024, "live");
  const copy = z.object({ pageId: PageId }).parse(await call("page.duplicate", { pageId }));
  const doc = new Doc();
  applyUpdate(doc, records.get(project.pages.get(copy.pageId)!.sourceDocId)!);
  expect(pageSourceToJSON(doc)).toEqual(pageSourceToJSON(source));
});
it("rejects oversized stored and buffered copies before inserting", async () => {
  const { call, source, records } = setup();
  vi.mocked(storedBytes).mockResolvedValueOnce(MAX_SOURCE_DOC_BYTES + 1);
  expect(await call("page.duplicate", { pageId })).toMatchObject({ code: "validation" });
  source.getText("html").insert(0, "x".repeat(MAX_SOURCE_DOC_BYTES));
  expect(await call("page.duplicate", { pageId })).toMatchObject({ code: "validation" });
  expect(records.size).toBe(1);
});
it("retains a dataset across page changes until explicitly cleared", async () => {
  const { call, project, nodes } = setup();
  const next = PageId.parse("page00000002");
  addPage(project, { ...project.pages.get(pageId)!, id: next }, "user");
  nodes
    ?.at(first.id)
    ?.update({ dataset: "sample", snapshotId: SnapshotId.parse("snap00000001") }, "user");
  const patch = (node: Record<string, unknown>) =>
    call("node.update", { boardId, nodeId: first.id, node });
  await patch({ pageId: next });
  expect(nodes?.get(first.id)).toMatchObject({ pageId: next, dataset: "sample", snapshotId: null });
  await patch({ dataset: null });
  expect(nodes?.get(first.id)).not.toHaveProperty("dataset");
});
it("rejects raw and resolved connector overflow before changing label or ends", async () => {
  const { call, project, nodes } = setup();
  const connector = createConnector(project, BOARD, {
    start: { x: 0, y: 0 },
    end: { x: 10, y: 10 },
  });
  nodes?.at(first.id)?.set("x", MAX_SIZE + 1000, "user");
  const before = encodeStateAsUpdate(project.doc);
  for (const end of [
    { x: MAX_COORD + 1, y: 0 },
    { x: 0, y: MAX_SIZE + 1 },
    { x: 0, y: 0, nodeId: first.id },
  ]) {
    expect(
      await call("node.update", { boardId, nodeId: connector.id, node: { end, label: "changed" } }),
    ).toMatchObject({ code: "validation" });
    expect(encodeStateAsUpdate(project.doc)).toEqual(before);
  }
});
it("rejects duplicate overflow on a root or descendant before copying any nodes", async () => {
  const { call, project, nodes } = setup();
  const { groupId } = z
    .object({ groupId: NodeId })
    .parse(await call("node.group", { boardId, nodeIds, action: "group" }));
  nodes?.at(second.id)?.set("y", -MAX_COORD, "user");
  const before = encodeStateAsUpdate(project.doc);
  for (const id of [second.id, groupId]) {
    expect(
      await call("node.duplicate", { boardId, nodeIds: [id], offset: { x: 0, y: -1 } }),
    ).toMatchObject({ code: "validation" });
    expect(encodeStateAsUpdate(project.doc)).toEqual(before);
  }
});
it.each(["start", "end"])(
  "checks the default duplicate offset on a connector's %s",
  async (key) => {
    const { call, project } = setup();
    const inside = { x: MAX_COORD - 100, y: 0 };
    const edge = { x: MAX_COORD, y: 20 };
    const connector = createConnector(project, boardId, {
      start: key === "start" ? edge : inside,
      end: key === "end" ? edge : inside,
    });
    const before = encodeStateAsUpdate(project.doc);
    expect(
      await call("node.duplicate", { boardId, nodeIds: [first.id, connector.id] }),
    ).toMatchObject({ code: "validation" });
    expect(encodeStateAsUpdate(project.doc)).toEqual(before);
  },
);
it("duplicates a whole group once, remaps child ids and moves it as a block", async () => {
  const { project, call, nodes } = setup();
  const { groupId } = z
    .object({ groupId: NodeId })
    .parse(
      await call("node.group", { boardId: BOARD, nodeIds: [first.id, second.id], action: "group" }),
    );
  const {
    nodeIds: [copy],
  } = z.object({ nodeIds: z.tuple([NodeId]) }).parse(
    await call("node.duplicate", {
      boardId: BOARD,
      nodeIds: [groupId, first.id],
      offset: { x: 12, y: 9 },
    }),
  );
  const copied = subtree(project, BOARD, [copy]);
  expect(copied.size).toBe(3);
  expect([...copied].every((id) => ![first.id, second.id, groupId].includes(id))).toBe(true);
  expect(nodes?.get(copy)).toMatchObject({ x: 12, y: 9 });
  await call("node.reorder", { boardId: BOARD, nodeId: copy, to: "back" });
  expect(new Set(readZOrder(project, BOARD).slice(0, 3))).toEqual(copied);
  expect(
    await call("node.group", { boardId: BOARD, nodeIds: [copy], action: "ungroup" }),
  ).toMatchObject({ groupId: null });
  expect(nodes?.has(copy)).toBe(false);
});
it("keeps locked frames fixed and synchronizes custom and breakpoint dimensions", async () => {
  const { call, nodes } = setup();
  const patch = (node: Record<string, unknown>) =>
    call("node.update", { boardId: BOARD, nodeId: first.id, node });
  await patch({ locked: true });
  expect(await patch({ w: 444 })).toMatchObject({ code: "conflict" });
  expect(await patch({ breakpointId: "desktop" })).toMatchObject({ code: "conflict" });
  expect(nodes?.get(first.id)?.w).toBe(400);
  await patch({ locked: false });
  await patch({ viewport: { breakpointId: "desktop" } });
  await patch({ viewport: { height: "auto" } });
  await call("breakpoint.update", { op: "update", id: "desktop", width: 1234 });
  expect(nodes?.get(first.id)).toMatchObject({
    w: 1234,
    viewport: { width: 1234, breakpointId: "desktop" },
  });
  await patch({ w: 501, h: 202 });
  expect(nodes?.get(first.id)).toMatchObject({
    w: 501,
    h: 202,
    viewport: { width: 501, height: 202 },
  });
  expect(nodes?.get(first.id)?.type).toBe("frame");
  expect(nodes?.get(first.id)).not.toHaveProperty("viewport.breakpointId");
});
it("recomputes connector bounds, detaches deleted targets and moves free ends", async () => {
  const { project, call, nodes } = setup();
  const connector = createConnector(project, BOARD, {
    start: { nodeId: first.id, x: 0, y: 0 },
    end: { x: 600, y: 100 },
  });
  const target = { boardId: BOARD, nodeId: connector.id };
  await call("node.update", { ...target, node: { end: { x: 750, y: 100 } } });
  const resized = nodes?.get(connector.id);
  expect(resized && resized.x + resized.w).toBe(750);
  await call("node.delete", { boardId: BOARD, nodeId: first.id });
  const detached = nodes?.get(connector.id);
  expect(detached).not.toHaveProperty("start.nodeId");
  await call("node.move", { ...target, x: (detached?.x ?? 0) + 20, y: (detached?.y ?? 0) + 10 });
  expect(nodes?.get(connector.id)).toMatchObject({ end: { x: 770, y: 110 } });
});
it("previews locked nodes, starts and page frames without mutation", async () => {
  const { project, call, nodes } = setup();
  createBoard(project);
  const id = createStartingPoint(project, BOARD, { frameId: first.id });
  nodes?.at(first.id)?.set("locked", true, "user");
  const before = project.boards.toJSON();
  expect(await call("board.delete", { boardId: BOARD })).toMatchObject({
    code: "orphaned_refs",
    orphans: { nodes: [first.id, second.id], startingPoints: [{ id }] },
  });
  expect(() => removePage({ project, role: "editor" }, first.pageId, false)).toThrow(/frames/);
  expect(project.boards.toJSON()).toEqual(before);
  expect(project.pages.has(first.pageId)).toBe(true);
});
it("preserves tag ids on reorder and rejects invalid replacements before editing", async () => {
  const { project, call } = setup();
  const pageId = first.pageId;
  const metaTags = [
    { name: "description", content: "New" },
    { name: "author", content: "Studio" },
  ];
  const result = await call("page.updateMeta", { pageId, metaTags, title: "Home" });
  expect(result).toMatchObject({ meta: { tags: metaTags } });
  const tags = project.pages.get(pageId)?.meta.tags ?? [];
  await call("page.updateMeta", { pageId, metaTags: [...tags].reverse() });
  expect(project.pages.get(pageId)?.meta.tags).toEqual([...tags].reverse());
  expect(
    await call("page.updateMeta", { pageId, title: "Other", metaTags: [...tags, ...tags] }),
  ).toMatchObject({ code: "validation" });
  expect(project.pages.get(pageId)?.meta.title).toBe("Home");
  expect(await call("page.setDatasets", { pageId, datasets: { " invalid": {} } })).toMatchObject({
    code: "validation",
  });
  expect(await call("page.setDatasets", { pageId, datasets: { sample: { count: 2 } } })).toEqual({
    datasets: { sample: { count: 2 } },
  });
  expect(await call("page.setDatasets", { pageId, datasets: {} })).toEqual({ datasets: {} });
});
it("changes the font independently of Tailwind and clears it on null", async () => {
  const { call } = setup();
  expect(
    await call("project.setSettings", { defaultFont: "Inter", writeTailwind: true }),
  ).toMatchObject({ defaultFont: "Inter", visualEditor: { writeTailwind: true } });
  const cleared = await call("project.setSettings", { defaultFont: null });
  expect(cleared).not.toHaveProperty("defaultFont");
  expect(cleared).toMatchObject({ visualEditor: { writeTailwind: true } });
});

it("orders and removes starting points and protects the default breakpoint", async () => {
  const { call } = setup();
  const start = (args: Record<string, unknown>) =>
    call("startingPoint.update", { boardId: BOARD, ...args });
  await start({ op: "create", frameId: first.id });
  const {
    startingPoints: [, entry],
  } = z
    .object({ startingPoints: z.tuple([z.unknown(), z.object({ id: z.string() })]) })
    .parse(await start({ op: "create", frameId: second.id }));
  await start({ ...entry, op: "rename", name: "Second" });
  await start({ ...entry, op: "describe", description: "Alternate" });
  expect(await start({ ...entry, op: "reorder", position: 0 })).toMatchObject({
    startingPoints: [{ ...entry, name: "Second", description: "Alternate" }, { frameId: first.id }],
  });
  expect(await start({ ...entry, op: "delete" })).toMatchObject({
    startingPoints: [{ frameId: first.id }],
  });
  const {
    breakpoints: [, mobile],
  } = z
    .object({ breakpoints: z.tuple([z.unknown(), z.object({ id: z.string() })]) })
    .parse(await call("breakpoint.update", { op: "add", name: "Phone", width: 390 }));
  expect(await call("breakpoint.update", { ...mobile, op: "setDefault" })).toMatchObject({
    defaultBreakpointId: mobile.id,
  });
  expect(await call("breakpoint.update", { ...mobile, op: "remove" })).toMatchObject({
    code: "conflict",
  });
});

const recording = {
  pageId,
  frameId: first.id,
  name: "Cart",
  actions: [{ t: "click", target: { vid: "abcd1234" } }],
};
it("checks project access and scope before scheduling any snapshot replay", async () => {
  const { role, call, replay, actor, project } = setup();
  const before = encodeStateAsUpdate(project.doc);
  for (const access of ["viewer", "guest-comment", "guest-view"] as const) {
    role(access);
    expect(await call("snapshot.create", recording)).toMatchObject({ code: "forbidden" });
  }
  role("guest-edit", false);
  expect(await call("snapshot.create", recording)).toMatchObject({ code: "forbidden" });
  role("guest-edit");
  actor.scopes = ["read"];
  expect(await call("snapshot.create", recording)).toMatchObject({ code: "forbidden" });
  expect(replay).not.toHaveBeenCalled();
  expect(encodeStateAsUpdate(project.doc)).toEqual(before);
  actor.scopes = ["write"];
  const saved = z
    .object({ snapshotId: SnapshotId, frameId: NodeId })
    .parse(await call("snapshot.create", recording));
  expect(saved.frameId).not.toBe(first.id);
  expect(replay).toHaveBeenCalledOnce();
  expect(JSON.parse(z.string().parse(replay.mock.calls[0]?.[1]?.body))).toMatchObject({
    snapshotId: saved.snapshotId,
    actions: recording.actions,
  });
  expect(project.snapshots.get(saved.snapshotId)?.actions).toEqual(recording.actions);
});

it("rejects a failed replay and guards against stale and unsuccessful repairs", async () => {
  const { project, call, replay } = setup();
  const before = encodeStateAsUpdate(project.doc);
  const fail = () => Promise.resolve(Response.json({ repairs: [], failedActionIndex: 0 }));
  replay.mockImplementationOnce(fail);
  expect(await call("snapshot.create", recording)).toMatchObject({
    code: "conflict",
    actionIndex: 0,
  });
  expect(encodeStateAsUpdate(project.doc)).toEqual(before);
  const { snapshotId } = z
    .object({ snapshotId: SnapshotId })
    .parse(await call("snapshot.create", recording));
  const fix = { snapshotId, fixes: [{ actionIndex: 0, vid: "abcd5678" }] };
  const saved = encodeStateAsUpdate(project.doc);
  replay.mockImplementationOnce(fail).mockImplementationOnce(fail);
  expect(await call("snapshot.repair", fix)).toMatchObject({ code: "conflict", actionIndex: 0 });
  expect(await call("snapshot.update", { snapshotId, delete: true })).toMatchObject({
    code: "orphaned_refs",
  });
  expect(encodeStateAsUpdate(project.doc)).toEqual(saved);
  replay.mockImplementationOnce(fail).mockImplementationOnce(() => {
    project.snapshots.at(snapshotId)?.set("actions", [{ t: "wait", ms: 5 }], "user");
    return Promise.resolve(Response.json({ repairs: [], failedActionIndex: null }));
  });
  expect(await call("snapshot.repair", fix)).toMatchObject({ code: "conflict" });
  expect(project.snapshots.get(snapshotId)?.actions).toEqual([{ t: "wait", ms: 5 }]);
});

it("applies proposals without returning recorded values", async () => {
  const { project, call } = setup();
  const { snapshotId } = z.object({ snapshotId: SnapshotId }).parse(
    await call("snapshot.create", {
      ...recording,
      actions: [
        {
          t: "type",
          text: "secret",
          replace: true,
          target: { vid: "abcd1234", fallback: { css: "#cart" } },
        },
      ],
    }),
  );
  const fixes = [{ actionIndex: 0, proposedVid: Vid.parse("abcd5678") }];
  project.snapshots.at(snapshotId)?.set("repair", fixes, "user");
  const result = await call("snapshot.repair", { snapshotId, fixes });
  expect(result).toMatchObject({ actions: [{ target: { vid: "abcd5678" }, textLength: 6 }] });
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(project.snapshots.get(snapshotId)?.repair).toBeUndefined();
});

it("applies quick presets in place and preserves the existing state on a second preset", async () => {
  const { project, call, replay, nodes } = setup();
  const target = { vid: "abcd1234" };
  const input = { pageId, frameId: first.id, name: "Hover" };
  for (const kind of ["hover", "focus"]) {
    replay.mockResolvedValueOnce(
      Response.json({
        repairs: [],
        failedActionIndex: null,
        presetAction: { t: "forceState", states: [kind], target },
      }),
    );
    const result = await call("snapshot.create", { ...input, preset: { kind, target } });
    expect(result).toEqual({
      snapshotId: nodes?.at(first.id)?.y.get("snapshotId"),
      frameId: first.id,
    });
  }
  const ids = [...project.snapshots.ids()];
  expect(ids).toHaveLength(1);
  expect(project.snapshots.get(ids[0]!)?.actions).toEqual(
    ["hover", "focus"].map((kind) => ({ t: "forceState", states: [kind], target })),
  );
  expect(JSON.parse(z.string().parse(replay.mock.calls[1]?.[1]?.body))).toMatchObject({
    snapshotId: ids[0],
    actions: [{ states: ["hover"] }],
  });
});

it("validates the whole selection before duplicating state frames", async () => {
  const { call, project } = setup();
  const before = encodeStateAsUpdate(project.doc);
  expect(
    await call("snapshot.show", {
      boardId,
      frameIds: [first.id, "frame0000099"],
      snapshotId: null,
      duplicate: true,
    }),
  ).toMatchObject({ code: "not_found" });
  expect(encodeStateAsUpdate(project.doc)).toEqual(before);
});

it("requires a displayed frame when ambiguous and rechecks its settings before repair", async () => {
  const { call, nodes, replay, project } = setup();
  const { snapshotId, frameId } = z
    .object({ snapshotId: SnapshotId, frameId: NodeId })
    .parse(await call("snapshot.create", recording));
  await call("snapshot.show", { boardId: BOARD, frameIds: [first.id], snapshotId });
  const fix = { snapshotId, fixes: [{ actionIndex: 0, vid: "abcd5678" }] };
  expect(await call("snapshot.repair", fix)).toMatchObject({ code: "validation" });
  expect(await call("snapshot.repair", { ...fix, frameId: second.id })).toMatchObject({
    code: "validation",
  });
  expect(replay).toHaveBeenCalledOnce();
  nodes?.at(frameId)?.set("h", 455, "user");
  replay
    .mockImplementationOnce(() =>
      Promise.resolve(Response.json({ failedActionIndex: 0, repairs: [] })),
    )
    .mockImplementationOnce((_url, init) => {
      expect(JSON.parse(z.string().parse(init?.body))).toMatchObject({ frame: { h: 455 } });
      nodes?.at(frameId)?.set("h", 500, "user");
      return Promise.resolve(Response.json({ failedActionIndex: null, repairs: [] }));
    });
  expect(await call("snapshot.repair", { ...fix, frameId })).toMatchObject({ code: "conflict" });
  expect(project.snapshots.get(snapshotId)?.actions).toEqual(recording.actions);
});

it("keeps the fresh fallback proposal when an accepted VID has gone stale", async () => {
  const { call, project, replay } = setup();
  const proposed = (proposedVid: string) =>
    Promise.resolve(
      Response.json({ failedActionIndex: null, repairs: [{ actionIndex: 0, proposedVid }] }),
    );
  replay
    .mockImplementationOnce(() => proposed("abcd5678"))
    .mockImplementationOnce(() => proposed("newv1234"));
  const { snapshotId } = z.object({ snapshotId: SnapshotId }).parse(
    await call("snapshot.create", {
      ...recording,
      actions: [{ t: "click", target: { vid: "abcd1234", fallback: { css: "#cart" } } }],
    }),
  );
  const fixes = [{ actionIndex: 0, proposedVid: "abcd5678" }];
  expect(project.snapshots.get(snapshotId)?.repair).toEqual(fixes);
  expect(await call("snapshot.repair", { snapshotId, fixes })).toMatchObject({ snapshotId });
  expect(project.snapshots.get(snapshotId)?.repair).toEqual([
    { actionIndex: 0, proposedVid: "newv1234" },
  ]);
});
