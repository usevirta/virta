import {
  addBoard,
  addNode,
  BoardId,
  BoardVoting,
  createPageSourceDoc,
  createProjectDoc,
  DocId,
  FlowId,
  ForbiddenError,
  NodeId,
  NotFoundError,
  pageSourceToJSON,
  projectDoc,
  SnapshotId,
  StartId,
  transactionOrigin,
  Vid,
  PageId,
  type Flow,
  type FrameNode,
  type ProjectRole,
} from "@virta/schema";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  createPage,
  deletePage,
  duplicatePage,
  pageDeletionImpact,
  pageSourcesApi,
  renamePage,
  type PageOpsContext,
  type PageSourcesApi,
} from "./page-ops";

const PROJECT_ID = "6f1c1b7e-3c55-4a8e-9a43-1b2f0f6f1a10";
const MISSING = PageId.parse("missing00000");

/** In-memory stand-in for the API: page sources are Y.Docs keyed by a fresh doc id. */
function fakeApi() {
  const sources = new Map<string, Y.Doc>();
  const store = (doc: Y.Doc) => {
    const id = DocId.parse(crypto.randomUUID());
    sources.set(id, doc);
    return id;
  };
  const api: PageSourcesApi = {
    create: vi.fn(() => Promise.resolve(store(createPageSourceDoc({}, "system")))),
    duplicate: vi.fn((_projectId: string, sourceDocId: DocId) => {
      const source = sources.get(sourceDocId);
      if (!source) return Promise.reject(new NotFoundError("missing"));
      return Promise.resolve(store(createPageSourceDoc(pageSourceToJSON(source), "system")));
    }),
  };
  return { api, sources };
}

function setup(role: ProjectRole = "editor") {
  const project = projectDoc(
    createProjectDoc(
      {
        settings: {
          breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
          defaultBreakpointId: "desktop",
          visualEditor: { writeTailwind: false },
        },
        libraryPrefix: "app",
      },
      "system",
    ),
  );
  const boardId = BoardId.parse("board0000001");
  addBoard(
    project,
    {
      id: boardId,
      name: "Board 1",
      order: 0,
      nodes: {},
      zOrder: [],
      flows: {},
      startingPoints: {},
    },
    "system",
  );
  const { api, sources } = fakeApi();
  const context: PageOpsContext = { projectId: PROJECT_ID, role, project, api };
  return { project, boardId, api, sources, context };
}

function frame(id: string, pageId: PageId, name?: string): FrameNode {
  return {
    id: NodeId.parse(id),
    type: "frame",
    x: 0,
    y: 0,
    w: 1440,
    h: 900,
    rotation: 0,
    locked: false,
    pageId,
    snapshotId: null,
    viewport: { width: 1440, height: "auto" },
    clip: true,
    ...(name === undefined ? {} : { name }),
  };
}

function flow(id: string, from: string, to: string): Flow {
  return {
    id: FlowId.parse(id),
    from: { frameId: NodeId.parse(from), vid: Vid.parse("a1b2c3d4") },
    trigger: "click",
    to: { frameId: NodeId.parse(to) },
    presentation: "navigate",
    animation: "instant",
    durationMs: 0,
    easing: "ease-out",
  };
}

describe("createPage", () => {
  it("creates the source through the API, then adds the entry as a user change", async () => {
    const { project, api, context } = setup();
    const origins: unknown[] = [];
    project.doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));

    const page = await createPage(context, { name: "Home" });

    expect(api.create).toHaveBeenCalledWith(PROJECT_ID);
    expect(project.pages.get(page.id)).toEqual({
      id: page.id,
      name: "Home",
      sourceDocId: page.sourceDocId,
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
    });
    expect(origins).toEqual(["user"]);
  });

  it("keeps the requested kind", async () => {
    const { context } = setup();
    expect((await createPage(context, { name: "Welcome", kind: "email" })).kind).toBe("email");
  });

  it("adds no entry when the API fails", async () => {
    const { project, api, context } = setup();
    vi.mocked(api.create).mockRejectedValueOnce(new Error("network"));
    await expect(createPage(context, { name: "Home" })).rejects.toThrow("network");
    expect(project.pages.size).toBe(0);
  });
});

describe("duplicatePage", () => {
  it("copies html/css/js/managedCss with identical data-vid values and the page properties", async () => {
    const { project, sources, context } = setup();
    const original = await createPage(context, { name: "Home", kind: "fragment" });
    const content = {
      html: '<main data-vid="a1b2c3d4"><h1 data-vid="e5f6g7h8">Hi</h1></main>',
      css: "h1 { margin: 0; }",
      js: "document.title = 'x';",
      managedCss: ".virta-e5f6g7h8 { color: red; }",
    };
    const source = sources.get(original.sourceDocId);
    if (!source) throw new Error("source missing");
    Y.applyUpdate(source, Y.encodeStateAsUpdate(createPageSourceDoc(content, "user")));
    project.pages.at(original.id)?.update(
      {
        meta: { title: "Home", tags: [{ name: "description", content: "Landing" }] },
        datasets: { default: { user: "Ada" } },
        deterministic: false,
        origin: {
          wireframeSectionId: NodeId.parse("section00001"),
          proposalId: "p1",
          screenKey: "home",
          generatedAt: "2026-10-06T10:00:00.000Z",
          detached: false,
        },
      },
      "system",
    );

    const copy = await duplicatePage(context, original.id, "Home copy");

    expect(copy.id).not.toBe(original.id);
    expect(copy.sourceDocId).not.toBe(original.sourceDocId);
    expect(project.pages.get(copy.id)).toEqual({
      id: copy.id,
      name: "Home copy",
      sourceDocId: copy.sourceDocId,
      meta: { title: "Home", tags: [{ name: "description", content: "Landing" }] },
      attachments: [],
      datasets: { default: { user: "Ada" } },
      kind: "fragment",
      deterministic: false,
    });
    const forked = sources.get(copy.sourceDocId);
    if (!forked) throw new Error("fork missing");
    expect(pageSourceToJSON(forked)).toEqual(content);
    const vids = (html: string) => [...html.matchAll(/data-vid="([^"]+)"/g)].map((m) => m[1]);
    expect(vids(pageSourceToJSON(forked).html)).toEqual(["a1b2c3d4", "e5f6g7h8"]);
  });

  it("fails with not_found for a missing page without calling the API", async () => {
    const { api, context } = setup();
    await expect(duplicatePage(context, MISSING, "X")).rejects.toBeInstanceOf(NotFoundError);
    expect(api.duplicate).not.toHaveBeenCalled();
  });
});

describe("renamePage", () => {
  it("renames an existing page and reports a missing one", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    expect(renamePage(context, page.id, "Start")).toBe(true);
    expect(project.pages.get(page.id)?.name).toBe("Start");
    expect(renamePage(context, MISSING, "X")).toBe(false);
  });
});

describe("deletePage", () => {
  it("removes the page, its frames with their flows, starting points and votes, and its snapshots", async () => {
    const { project, boardId, sources, context } = setup();
    const doomed = await createPage(context, { name: "Doomed" });
    const kept = await createPage(context, { name: "Kept" });
    addNode(project, boardId, frame("framedoomed1", doomed.id, "Doomed · desktop"), "system");
    addNode(project, boardId, frame("framedoomed2", doomed.id), "system");
    addNode(project, boardId, frame("framekept001", kept.id), "system");
    const board = project.boards.at(boardId);
    board
      ?.record("flows")
      ?.set(
        FlowId.parse("flowout00001"),
        flow("flowout00001", "framedoomed1", "framekept001"),
        "system",
      );
    board
      ?.record("flows")
      ?.set(
        FlowId.parse("flowin000001"),
        flow("flowin000001", "framekept001", "framedoomed2"),
        "system",
      );
    board
      ?.record("flows")
      ?.set(
        FlowId.parse("flowkept0001"),
        flow("flowkept0001", "framekept001", "framekept001"),
        "system",
      );
    board?.record("startingPoints")?.set(
      StartId.parse("start0000001"),
      {
        id: StartId.parse("start0000001"),
        name: "Flow 1",
        frameId: NodeId.parse("framedoomed1"),
      },
      "system",
    );
    const votes = BoardVoting.shape.votes.parse({ framedoomed1: {}, framekept001: {} });
    board?.update({ voting: { active: true, votesPerUser: 3, votes } }, "system");
    const snapshotId = SnapshotId.parse("snapshot0001");
    project.snapshots.set(
      snapshotId,
      { id: snapshotId, pageId: doomed.id, name: "Open", actions: [] },
      "system",
    );

    expect(pageDeletionImpact(project, doomed.id)).toEqual({
      frames: [
        { boardId, nodeId: "framedoomed1", name: "Doomed · desktop" },
        { boardId, nodeId: "framedoomed2", name: undefined },
      ],
      snapshots: [snapshotId],
    });

    const undo = new Y.UndoManager(
      [project.doc.getMap("pages"), project.doc.getMap("boards"), project.doc.getMap("snapshots")],
      {
        trackedOrigins: new Set(["user"]),
      },
    );
    const before = JSON.stringify(project.doc.toJSON());
    expect(deletePage(context, doomed.id)?.frames).toHaveLength(2);

    expect(project.pages.ids()).toEqual([kept.id]);
    expect(board?.record("nodes")?.ids()).toEqual(["framekept001"]);
    expect(board?.list("zOrder")?.toArray()).toEqual(["framekept001"]);
    expect(board?.record("flows")?.ids()).toEqual(["flowkept0001"]);
    expect(board?.record("startingPoints")?.size).toBe(0);
    expect(board?.object("voting")?.record("votes")?.ids()).toEqual(["framekept001"]);
    expect(project.snapshots.size).toBe(0);
    // The source subdocument stays: undo and versions point back at it.
    expect(sources.has(doomed.sourceDocId)).toBe(true);

    undo.undo();
    expect(JSON.stringify(project.doc.toJSON())).toBe(before);
  });

  it("removes locked frames and everything below them by parentId", async () => {
    const { project, boardId, context } = setup();
    const doomed = await createPage(context, { name: "Doomed" });
    addNode(project, boardId, frame("framedoomed1", doomed.id), "system");
    const board = project.boards.at(boardId);
    board?.record("nodes")?.at(NodeId.parse("framedoomed1"))?.set("locked", true, "system");
    for (const [id, parentId] of [
      ["childnode001", "framedoomed1"],
      ["childnode002", "childnode001"],
    ] as const) {
      addNode(
        project,
        boardId,
        {
          id: NodeId.parse(id),
          type: "group",
          x: 0,
          y: 0,
          w: 10,
          h: 10,
          rotation: 0,
          locked: true,
          parentId: NodeId.parse(parentId),
        },
        "system",
      );
    }
    deletePage(context, doomed.id);
    expect(board?.record("nodes")?.ids()).toEqual([]);
    expect(board?.list("zOrder")?.toArray()).toEqual([]);
  });

  it("returns null for a missing page", () => {
    const { context } = setup();
    expect(deletePage(context, MISSING)).toBeNull();
  });
});

describe("permissions", () => {
  it.each<ProjectRole>(["viewer", "guest-comment", "guest-view"])(
    "refuses every page change for %s",
    async (role) => {
      const { project, api, context } = setup(role);
      const editable = setup().context;
      const page = await createPage({ ...editable, project }, { name: "Home" });

      await expect(createPage(context, { name: "X" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(duplicatePage(context, page.id, "X")).rejects.toBeInstanceOf(ForbiddenError);
      expect(() => renamePage(context, page.id, "X")).toThrow(ForbiddenError);
      expect(() => deletePage(context, page.id)).toThrow(ForbiddenError);
      expect(api.create).not.toHaveBeenCalled();
      expect(project.pages.get(page.id)?.name).toBe("Home");
    },
  );

  it.each<ProjectRole>(["admin", "editor", "guest-edit"])("allows %s", async (role) => {
    const { context } = setup(role);
    await expect(createPage(context, { name: "Home" })).resolves.toMatchObject({ name: "Home" });
  });
});

describe("pageSourcesApi", () => {
  it("posts to the page routes and returns the new doc id", async () => {
    const sourceDocId = crypto.randomUUID();
    const json = vi.fn(() => Promise.resolve({ sourceDocId }));
    const api = pageSourcesApi({ json } as never);
    await expect(api.create(PROJECT_ID)).resolves.toBe(sourceDocId);
    await expect(api.duplicate(PROJECT_ID, DocId.parse(sourceDocId))).resolves.toBe(sourceDocId);
    expect(json.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([
      ["POST", `/projects/${PROJECT_ID}/pages`],
      ["POST", `/projects/${PROJECT_ID}/pages/${sourceDocId}/duplicate`],
    ]);
  });
});
