import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  AssetId,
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
  type ProjectDocAccessor,
  type ProjectRole,
} from "../index";
import {
  addPageAttachment,
  createPage,
  deletePage,
  duplicatePage,
  MAX_PAGE_META_TAGS,
  pageDeletionImpact,
  removePageAttachment,
  renamePage,
  setPageAllowFrames,
  setPageDeterministic,
  setPageKind,
  addPageMetaTag,
  movePageMetaTag,
  removePageMetaTag,
  setPageMetaTag,
  setPageTitle,
  type PageOpsContext,
  type PageSourcesApi,
} from "./page-ops";
import { readZOrder } from "./z-order";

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
    setPageTitle(context, original.id, "Home");
    setPageAllowFrames(context, original.id, true);
    addPageMetaTag(context, original.id, { name: "description", content: "Landing" });
    project.pages.at(original.id)?.update(
      {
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
      meta: {
        title: "Home",
        tags: [{ id: expect.any(String) as string, name: "description", content: "Landing" }],
      },
      attachments: [],
      datasets: { default: { user: "Ada" } },
      kind: "fragment",
      deterministic: false,
      allowFrames: true,
    });
    const forked = sources.get(copy.sourceDocId);
    if (!forked) throw new Error("fork missing");
    expect(pageSourceToJSON(forked)).toEqual(content);
    const vids = (html: string) => [...html.matchAll(/data-vid="([^"]+)"/g)].map((m) => m[1]);
    expect(vids(pageSourceToJSON(forked).html)).toEqual(["a1b2c3d4", "e5f6g7h8"]);
  });

  it("omits allowFrames when the original explicitly disables it", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    project.pages.at(page.id)?.set("allowFrames", false, "system");
    const copy = await duplicatePage(context, page.id, "Home copy");
    expect(project.pages.get(copy.id)).not.toHaveProperty("allowFrames");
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

describe("page properties", () => {
  /** A peer that starts from the project as it is now. */
  const peerOf = (doc: Y.Doc) => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    return projectDoc(copy);
  };
  const sync = (a: Y.Doc, b: Y.Doc) => {
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  };
  const tagsOf = (project: ProjectDocAccessor, pageId: PageId) =>
    project.pages.get(pageId)?.meta.tags.map(({ name, content }) => [name, content]);

  it("writes the kind, the deterministic flag, the title and the meta tags", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    expect(setPageKind(context, page.id, "email")).toBe(true);
    expect(setPageKind(context, page.id, "email")).toBe(false);
    expect(setPageDeterministic(context, page.id, false)).toBe(true);
    expect(setPageTitle(context, page.id, "  Home · Acme  ")).toBe(true);
    const id = addPageMetaTag(context, page.id, { name: "description", content: "Order online" });
    expect(id).not.toBeNull();
    expect(project.pages.get(page.id)).toMatchObject({
      kind: "email",
      deterministic: false,
      meta: { title: "Home · Acme", tags: [{ id, name: "description", content: "Order online" }] },
    });
    expect(setPageMetaTag(context, page.id, id!, { content: "Order now" })).toBe(true);
    expect(setPageMetaTag(context, page.id, id!, { content: "Order now" })).toBe(false);
    // A blank title removes it and keeps the tags.
    expect(setPageTitle(context, page.id, " ")).toBe(true);
    expect(project.pages.get(page.id)?.meta).toEqual({
      tags: [{ id, name: "description", content: "Order now" }],
    });
    expect(removePageMetaTag(context, page.id, id!)).toBe(true);
    expect(removePageMetaTag(context, page.id, id!)).toBe(false);
    expect(project.pages.get(page.id)?.meta).toEqual({ tags: [] });
    expect(setPageKind(context, MISSING, "screen")).toBe(false);
    expect(addPageMetaTag(context, MISSING)).toBeNull();
  });

  it("writes allowFrames only when enabled and skips unchanged or missing pages", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const origins: unknown[] = [];
    project.doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));
    expect(setPageAllowFrames(context, MISSING, true)).toBe(false);
    expect(setPageAllowFrames(context, page.id, false)).toBe(false);
    expect(setPageAllowFrames(context, page.id, true)).toBe(true);
    expect(project.pages.get(page.id)?.allowFrames).toBe(true);
    expect(setPageAllowFrames(context, page.id, true)).toBe(false);
    expect(setPageAllowFrames(context, page.id, false)).toBe(true);
    expect(project.pages.at(page.id)?.y.has("allowFrames")).toBe(false);
    expect(origins).toEqual(["user", "user"]);
  });

  it("orders tags by key and moves one without touching the others", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const [a, b, c] = ["a", "b", "c"].map((name) =>
      addPageMetaTag(context, page.id, { name, content: "" }),
    );
    expect(tagsOf(project, page.id)?.map(([name]) => name)).toEqual(["a", "b", "c"]);
    const before = project.pages.get(page.id)?.meta.tags.map((tag) => tag.id);
    expect(before).toEqual([a, b, c]);
    expect(movePageMetaTag(context, page.id, c!, a!)).toBe(true);
    expect(tagsOf(project, page.id)?.map(([name]) => name)).toEqual(["c", "a", "b"]);
    expect(movePageMetaTag(context, page.id, c!, null)).toBe(true);
    expect(tagsOf(project, page.id)?.map(([name]) => name)).toEqual(["a", "b", "c"]);
    expect(movePageMetaTag(context, page.id, c!, null)).toBe(false);
  });

  it("is one undoable user transaction per change", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const origins: unknown[] = [];
    project.doc.on("afterTransaction", (transaction: Y.Transaction) => {
      origins.push(transactionOrigin(transaction));
    });
    setPageTitle(context, page.id, "Home");
    addPageMetaTag(context, page.id);
    expect(origins).toEqual(["user", "user"]);
  });

  it("keeps a title and a tag edited at once by two peers", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const tag = addPageMetaTag(context, page.id, { name: "description", content: "Old" })!;
    const a = peerOf(project.doc);
    const b = peerOf(project.doc);
    setPageKind({ ...context, project: a }, page.id, "fragment");
    setPageTitle({ ...context, project: a }, page.id, "From A");
    setPageDeterministic({ ...context, project: b }, page.id, false);
    setPageMetaTag({ ...context, project: b }, page.id, tag, { content: "From B" });
    sync(a.doc, b.doc);
    const merged = a.pages.get(page.id);
    expect(merged).toEqual(b.pages.get(page.id));
    expect(merged).toMatchObject({
      kind: "fragment",
      deterministic: false,
      meta: { title: "From A", tags: [{ id: tag, name: "description", content: "From B" }] },
    });
  });

  it("keeps edits of two different tags, and of two fields of one tag, made at once", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const one = addPageMetaTag(context, page.id, { name: "description", content: "" })!;
    const two = addPageMetaTag(context, page.id, { name: "robots", content: "" })!;
    const a = peerOf(project.doc);
    const b = peerOf(project.doc);
    setPageMetaTag({ ...context, project: a }, page.id, one, { content: "From A" });
    setPageMetaTag({ ...context, project: b }, page.id, two, { content: "noindex" });
    setPageMetaTag({ ...context, project: b }, page.id, one, { name: "summary" });
    sync(a.doc, b.doc);
    for (const peer of [a, b]) {
      expect(tagsOf(peer, page.id)).toEqual([
        ["summary", "From A"],
        ["robots", "noindex"],
      ]);
    }
  });

  it("keeps a tag a peer adds while another edits, removes or adds one", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const one = addPageMetaTag(context, page.id, { name: "description", content: "" })!;
    const gone = addPageMetaTag(context, page.id, { name: "keywords", content: "x" })!;
    const a = peerOf(project.doc);
    const b = peerOf(project.doc);
    addPageMetaTag({ ...context, project: a }, page.id, { name: "robots", content: "noindex" });
    setPageMetaTag({ ...context, project: b }, page.id, one, { content: "Cart" });
    removePageMetaTag({ ...context, project: b }, page.id, gone);
    addPageMetaTag({ ...context, project: b }, page.id, { name: "author", content: "Acme" });
    sync(a.doc, b.doc);
    const merged = tagsOf(a, page.id);
    expect(merged).toEqual(tagsOf(b, page.id));
    expect(merged).toHaveLength(3);
    expect(merged).toEqual(
      expect.arrayContaining([
        ["description", "Cart"],
        ["robots", "noindex"],
        ["author", "Acme"],
      ]),
    );
    expect(merged?.[0]).toEqual(["description", "Cart"]);
  });

  it("lays out a page still in the legacy layout before editing it", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const entry = project.pages.y.get(page.id) as Y.Map<unknown>;
    entry.delete("metaTags");
    entry.set("meta", { title: "Legacy", tags: [{ name: "description", content: "Old" }] });
    expect(project.pages.get(page.id)?.meta).toEqual({
      title: "Legacy",
      tags: [{ id: "m0", name: "description", content: "Old" }],
    });
    expect(setPageMetaTag(context, page.id, "m0", { content: "New" })).toBe(true);
    expect(project.pages.get(page.id)?.meta).toEqual({
      title: "Legacy",
      tags: [{ id: "m0", name: "description", content: "New" }],
    });
  });

  it("caps the number of tags", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    for (let i = 0; i < MAX_PAGE_META_TAGS; i++) addPageMetaTag(context, page.id);
    expect(addPageMetaTag(context, page.id)).toBeNull();
    expect(project.pages.get(page.id)?.meta.tags).toHaveLength(MAX_PAGE_META_TAGS);
  });
});

describe("page attachments", () => {
  const JSON_ASSET = AssetId.parse("c0c0c0c0-0000-4000-8000-000000000001");
  const PDF_ASSET = AssetId.parse("c0c0c0c0-0000-4000-8000-000000000002");

  it("attaches assets once, in order, and detaches them, each one user transaction", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const origins: unknown[] = [];
    project.doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));

    expect(addPageAttachment(context, page.id, JSON_ASSET)).toBe(true);
    expect(addPageAttachment(context, page.id, PDF_ASSET)).toBe(true);
    expect(addPageAttachment(context, page.id, JSON_ASSET)).toBe(false);
    expect(project.pages.get(page.id)?.attachments).toEqual([JSON_ASSET, PDF_ASSET]);

    expect(removePageAttachment(context, page.id, JSON_ASSET)).toBe(true);
    expect(removePageAttachment(context, page.id, JSON_ASSET)).toBe(false);
    expect(project.pages.get(page.id)?.attachments).toEqual([PDF_ASSET]);
    expect(origins).toEqual(["user", "user", "user", "user", "user"]);
  });

  it("keeps attachments two peers add at once", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const peer = projectDoc(new Y.Doc());
    Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(project.doc));
    addPageAttachment(context, page.id, JSON_ASSET);
    addPageAttachment({ ...context, project: peer }, page.id, PDF_ASSET);
    Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(peer.doc));
    expect([...(project.pages.get(page.id)?.attachments ?? [])].sort()).toEqual([
      JSON_ASSET,
      PDF_ASSET,
    ]);
  });

  it("creates the list with the page and never replaces it", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    const list = project.pages.y.get(page.id);
    expect(list instanceof Y.Map && list.get("attachments") instanceof Y.Array).toBe(true);
    // A page entry a peer wrote without the list is left alone.
    project.pages.at(page.id)?.y.delete("attachments");
    expect(addPageAttachment(context, page.id, JSON_ASSET)).toBe(false);
    expect((project.pages.y.get(page.id) as Y.Map<unknown>).has("attachments")).toBe(false);
  });

  it("does nothing on a missing page", () => {
    const { context } = setup();
    expect(addPageAttachment(context, MISSING, JSON_ASSET)).toBe(false);
    expect(removePageAttachment(context, MISSING, JSON_ASSET)).toBe(false);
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
    expect(readZOrder(project, boardId)).toEqual(["framekept001"]);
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
    expect(readZOrder(project, boardId)).toEqual([]);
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
      expect(() => setPageKind(context, page.id, "email")).toThrow(ForbiddenError);
      expect(() => setPageTitle(context, page.id, "X")).toThrow(ForbiddenError);
      expect(() => addPageMetaTag(context, page.id)).toThrow(ForbiddenError);
      expect(() => setPageMetaTag(context, page.id, "m0", { name: "x" })).toThrow(ForbiddenError);
      expect(() => removePageMetaTag(context, page.id, "m0")).toThrow(ForbiddenError);
      expect(() => movePageMetaTag(context, page.id, "m0", null)).toThrow(ForbiddenError);
      expect(() => setPageDeterministic(context, page.id, false)).toThrow(ForbiddenError);
      expect(() => setPageAllowFrames(context, page.id, true)).toThrow(ForbiddenError);
      const asset = AssetId.parse("c0c0c0c0-0000-4000-8000-000000000001");
      expect(() => addPageAttachment(context, page.id, asset)).toThrow(ForbiddenError);
      expect(() => removePageAttachment(context, page.id, asset)).toThrow(ForbiddenError);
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
