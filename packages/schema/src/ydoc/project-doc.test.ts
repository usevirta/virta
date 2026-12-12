import { describe, expect, expectTypeOf, it } from "vitest";
import * as Y from "yjs";
import { Board } from "../doc/board";
import {
  boardFixture,
  componentFixture,
  flowFixture,
  ids,
  nodeFixtures,
  pageFixture,
  pageSourceFixture,
  projectFixture,
  snapshotFixture,
} from "../doc/fixtures";
import { Flow } from "../doc/flow";
import { BoardId, ComponentId, ImportId, PageId, SnapshotId, UserId } from "../doc/ids";
import { Component } from "../doc/library";
import { Node } from "../doc/nodes";
import { Page } from "../doc/page";
import { ProjectDoc } from "../doc/project";
import { Snapshot } from "../doc/snapshot";
import { CURRENT_SCHEMA_VERSION, migrateDoc } from "../migrations";
import { transactionOrigin, type DocOrigin } from "./accessors";
import { createPageSourceDoc, pageSourceToJSON } from "./page-doc";
import {
  addBoard,
  addComponent,
  addNode,
  addPage,
  createProjectDoc,
  projectDoc,
  projectDocToJSON,
} from "./project-doc";
import type { NodeId } from "../doc/ids";
import type { FrameNode } from "../doc/nodes";
import type { ProjectSettings } from "../doc/project";

const settings: ProjectSettings = projectFixture.meta.settings;
const boardId = BoardId.parse(ids.board);
const emptyBoard = Board.parse({
  id: ids.board,
  name: "Main",
  order: 0,
  nodes: {},
  flows: {},
  startingPoints: {},
});
const frame = Node.parse(nodeFixtures.frame);
const sticky = Node.parse(nodeFixtures.sticky);

function newProject() {
  const doc = createProjectDoc({ settings, libraryPrefix: "v" }, "system");
  return { doc, project: projectDoc(doc) };
}

/** Exchanges missing updates in both directions. */
function sync(a: Y.Doc, b: Y.Doc) {
  const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, toB);
  Y.applyUpdate(a, toA);
}

function clone(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

function recordOrigins(doc: Y.Doc): (DocOrigin | undefined)[] {
  const origins: (DocOrigin | undefined)[] = [];
  doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));
  return origins;
}

describe("createProjectDoc", () => {
  it("creates the full top-level structure and validates", () => {
    const { doc } = newProject();
    expect(projectDocToJSON(doc)).toEqual({
      meta: { schemaVersion: CURRENT_SCHEMA_VERSION, settings },
      boards: {},
      pages: {},
      snapshots: {},
      tokens: { collections: {}, textStyles: {}, effectStyles: {}, gridStyles: {} },
      library: { prefix: "v", components: {}, iconSets: {}, fonts: {} },
      imports: {},
    });
  });

  it("lays out nested structures as shared types", () => {
    const { doc } = newProject();
    expect(doc.getMap("meta").get("settings")).toBeInstanceOf(Y.Map);
    expect(doc.getMap("tokens").get("collections")).toBeInstanceOf(Y.Map);
    expect(doc.getMap("library").get("components")).toBeInstanceOf(Y.Map);
  });

  it("rejects invalid init", () => {
    expect(() => createProjectDoc({ settings, libraryPrefix: "virta" }, "system")).toThrow();
    expect(() =>
      createProjectDoc(
        { settings: { ...settings, defaultBreakpointId: 1 } as never, libraryPrefix: "v" },
        "system",
      ),
    ).toThrow();
  });

  it("fails validation on an empty, unsynced doc", () => {
    expect(() => projectDocToJSON(new Y.Doc())).toThrow();
  });
});

describe("project doc with board, frame and page", () => {
  it("adds a board, a frame node and a page with its source doc; toJSON validates", () => {
    const { doc, project } = newProject();
    const sourceDoc = createPageSourceDoc(pageSourceFixture, "user");
    addBoard(project, emptyBoard, "user");
    addNode(project, boardId, frame, "user");
    addPage(project, Page.parse(pageFixture), "user");

    const json = projectDocToJSON(doc);
    expect(ProjectDoc.safeParse(json).success).toBe(true);
    expect(json.boards[boardId]?.nodes[frame.id]).toEqual({
      ...frame,
      z: expect.any(String) as string,
    });
    expect(json.pages[PageId.parse(ids.page)]?.sourceDocId).toBe(ids.pageSourceDoc);
    expect(pageSourceToJSON(sourceDoc)).toEqual(pageSourceFixture);
  });

  function populatedProject() {
    const { doc, project } = newProject();
    const fixture = ProjectDoc.parse(projectFixture);
    for (const board of Object.values(fixture.boards)) addBoard(project, board, "user");
    for (const page of Object.values(fixture.pages)) addPage(project, page, "user");
    for (const snapshot of Object.values(fixture.snapshots)) {
      project.snapshots.set(snapshot.id, snapshot, "user");
    }
    project.tokens.update(fixture.tokens, "user");
    const { components, ...library } = fixture.library;
    project.library.update(library, "user");
    for (const component of Object.values(components)) addComponent(project, component, "user");
    for (const [id, entry] of Object.entries(fixture.imports))
      project.imports.set(ImportId.parse(id), entry, "user");
    project.meta.set("settings", fixture.meta.settings, "user");

    return { doc, fixture };
  }

  it("preserves the full v13 project when migrating to the current version without a default font", () => {
    const { doc, fixture } = populatedProject();
    doc.getMap("meta").set("schemaVersion", 13);
    const legacy = clone(doc);
    migrateDoc(legacy);
    expect(projectDocToJSON(legacy)).toEqual({
      ...fixture,
      meta: { ...fixture.meta, schemaVersion: CURRENT_SCHEMA_VERSION },
    });
    expect(projectDocToJSON(legacy).meta.settings).not.toHaveProperty("defaultFont");
  });

  it("round-trips the full project fixture through the accessors", () => {
    const { doc, fixture } = populatedProject();
    expect(projectDocToJSON(doc)).toEqual(fixture);
    expect(projectDocToJSON(clone(doc))).toEqual(fixture);
  });

  it("stores nodes, flows and votes as shared types", () => {
    const { project } = newProject();
    addBoard(project, Board.parse(boardFixture), "user");
    const board = project.boards.at(boardId);
    expect(board?.y.get("nodes")).toBeInstanceOf(Y.Map);
    expect(board?.record("nodes")?.at(frame.id)?.y).toBeInstanceOf(Y.Map);
    expect(board?.y.has("zOrder")).toBe(false);
    expect(board?.record("flows")?.at(Flow.parse(flowFixture).id)?.y).toBeInstanceOf(Y.Map);
    expect(board?.object("voting")?.record("votes")?.at(sticky.id)?.y).toBeInstanceOf(Y.Map);
  });

  it("stacks added nodes on top, and a node added again keeps its place", () => {
    const { project } = newProject();
    addBoard(project, emptyBoard, "user");
    addNode(project, boardId, frame, "user");
    const nodes = project.boards.at(boardId)?.record("nodes");
    const first = nodes?.get(frame.id)?.z ?? "";
    addNode(project, boardId, { ...sticky, z: "0V" }, "user");
    addNode(project, boardId, { ...frame, x: 99 }, "user");
    expect(nodes?.get(frame.id)?.z).toBe(first);
    expect((nodes?.get(sticky.id)?.z ?? "") > first).toBe(true);
    expect(project.boards.at(boardId)?.record("nodes")?.get(frame.id)?.x).toBe(99);
  });

  it("rejects invalid entities and missing boards", () => {
    const { project } = newProject();
    expect(() => addBoard(project, { ...emptyBoard, name: 1 } as never, "user")).toThrow();
    expect(() => addNode(project, boardId, frame, "user")).toThrow(/not found/);
    expect(() =>
      addPage(project, { ...Page.parse(pageFixture), kind: "x" } as never, "user"),
    ).toThrow();
  });

  it("adds component metadata to the project library", () => {
    const { doc, project } = newProject();
    const component = Component.parse(componentFixture);
    addComponent(project, component, "user");
    expect(projectDocToJSON(doc).library.components[component.id]).toEqual(component);
  });

  it("round-trips a typed component through the components record", () => {
    const { project } = newProject();
    const component = Component.parse(componentFixture);
    const components = project.library.record("components");
    components?.set(component.id, component, "user");
    expect(components?.get(component.id)).toEqual(component);
    expect(components?.get(component.id)?.props.map((prop) => prop.name)).toEqual(["variant"]);
    expect(project.library.toJSON().components[component.id]).toEqual(component);
    // The lists are stored keyed, so peers merge them item by item.
    const stored = components?.at(component.id);
    expect(stored?.y.get("propItems")).toBeInstanceOf(Y.Map);
    expect(stored?.y.has("props")).toBe(false);
    // Field reads and writes on the entry use the typed shape too.
    expect(stored?.get("slots")).toEqual(component.slots);
    stored?.set("slots", [{ id: "slot00000002", name: "icon" }], "user");
    expect(components?.get(component.id)?.slots).toEqual([{ id: "slot00000002", name: "icon" }]);
  });

  it("detects invalid content written by a peer", () => {
    const { doc, project } = newProject();
    addBoard(project, emptyBoard, "user");
    project.boards.at(boardId)?.y.set("name", 42);
    expect(() => projectDocToJSON(doc)).toThrow();
  });
});

describe("typed accessors", () => {
  it("reads and writes nested fields without raw keys", () => {
    const { doc, project } = newProject();
    addBoard(project, emptyBoard, "user");
    addNode(project, boardId, frame, "user");
    const node = project.boards.at(boardId)?.record("nodes")?.at(frame.id);
    node?.set("x", 40, "user");
    node?.update({ y: 50, name: "Home" }, "user");
    node?.update({ name: undefined }, "user");
    expect(node?.get("x")).toBe(40);
    expect(node?.toJSON()).toEqual({ ...frame, x: 40, y: 50, z: expect.any(String) as string });

    project.meta
      .object("settings")
      ?.objects("breakpoints")
      ?.push([{ id: "mobile", name: "Mobile", width: 390 }], "user");
    project.meta.object("settings")?.set("defaultBreakpointId", "mobile", "user");
    expect(projectDocToJSON(doc).meta.settings.breakpoints.map((b) => b.id)).toEqual([
      "desktop",
      "mobile",
    ]);

    const board = project.boards.at(boardId);
    board?.record("nodes")?.delete(frame.id, "user");
    expect(board?.record("nodes")?.size).toBe(0);
  });

  it("returns copies, so mutating a read value does not change the doc", () => {
    const { project } = newProject();
    addBoard(project, emptyBoard, "user");
    addNode(project, boardId, frame, "user");
    const read = project.boards.at(boardId)?.record("nodes")?.get(frame.id) as FrameNode;
    read.viewport.width = 1;
    const again = project.boards.at(boardId)?.record("nodes")?.get(frame.id) as FrameNode;
    expect(again.viewport.width).toBe(1280);
  });

  it("exposes no any in accessor types", () => {
    const { project } = newProject();
    const board = project.boards.at(boardId);
    const nodes = board?.record("nodes");
    const pageId = PageId.parse(ids.page);
    expectTypeOf(project.boards.get(boardId)).not.toBeAny();
    expectTypeOf(project.boards.get(boardId)).toEqualTypeOf<Board | undefined>();
    expectTypeOf(project.boards.ids()).toEqualTypeOf<BoardId[]>();
    expectTypeOf(nodes?.get(frame.id)).toEqualTypeOf<Node | undefined>();
    expectTypeOf(nodes?.ids()).toEqualTypeOf<NodeId[] | undefined>();
    expectTypeOf(board?.get("name")).toEqualTypeOf<string | undefined>();
    expectTypeOf(project.pages.at(pageId)?.toJSON()).toEqualTypeOf<Page | undefined>();
    expectTypeOf(project.snapshots.get(SnapshotId.parse(ids.snapshot))).toEqualTypeOf<
      Snapshot | undefined
    >();
    expectTypeOf(
      project.library.record("components")?.get(ComponentId.parse("comp00000001")),
    ).toEqualTypeOf<Component | undefined>();
    expectTypeOf(project.meta.get("schemaVersion")).toEqualTypeOf<number>();
    // @ts-expect-error nodes is a record, not a list
    board?.list("nodes");
    // @ts-expect-error name is a plain value, not a shared type
    board?.object("name");
    // @ts-expect-error values must match the field type
    board?.set("order", "first", "user");
    // @ts-expect-error origins are a closed set
    board?.set("order", 1, "someone");
  });
});

describe("transaction origin", () => {
  it("propagates the origin of every mutation helper", () => {
    const { doc, project } = newProject();
    const origins = recordOrigins(doc);
    addBoard(project, emptyBoard, "user");
    addNode(project, boardId, frame, "agent");
    addPage(project, Page.parse(pageFixture), "normalizer");
    project.snapshots.set(
      Snapshot.parse(snapshotFixture).id,
      Snapshot.parse(snapshotFixture),
      "restore",
    );
    project.boards.at(boardId)?.record("nodes")?.at(frame.id)?.set("x", 1, "migration");
    project.boards.at(boardId)?.set("name", "Renamed", "system");
    expect(origins).toEqual(["user", "agent", "normalizer", "restore", "migration", "system"]);
  });

  it("runs addNode in a single transaction", () => {
    const { doc, project } = newProject();
    addBoard(project, emptyBoard, "user");
    const origins = recordOrigins(doc);
    addNode(project, boardId, frame, "agent");
    expect(origins).toEqual(["agent"]);
  });

  it("marks remote updates as having no local origin", () => {
    const { doc } = newProject();
    const remote = new Y.Doc();
    const origins = recordOrigins(remote);
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc), "remote");
    expect(origins).toEqual([undefined]);
  });
});

describe("convergence", () => {
  it("two docs synced via Y.applyUpdate converge on the same JSON", () => {
    const { doc: a, project: pa } = newProject();
    addBoard(pa, emptyBoard, "user");
    addNode(pa, boardId, frame, "user");
    const b = clone(a);
    const pb = projectDoc(b);
    expect(projectDocToJSON(b)).toEqual(projectDocToJSON(a));

    // Concurrent edits on both sides.
    pa.boards.at(boardId)?.record("nodes")?.at(frame.id)?.set("x", 10, "user");
    pb.boards.at(boardId)?.record("nodes")?.at(frame.id)?.set("y", 20, "user");
    addNode(pa, boardId, sticky, "user");
    addNode(pb, boardId, Node.parse(nodeFixtures.text), "agent");
    addPage(pb, Page.parse(pageFixture), "user");
    pa.boards.at(boardId)?.set("name", "From A", "user");
    pb.boards.at(boardId)?.set("order", 5, "user");
    pa.boards
      .at(boardId)
      ?.record("flows")
      ?.set(Flow.parse(flowFixture).id, Flow.parse(flowFixture), "user");

    sync(a, b);
    const ja = projectDocToJSON(a);
    expect(projectDocToJSON(b)).toEqual(ja);

    const board = ja.boards[boardId];
    expect(board?.nodes[frame.id]).toMatchObject({ x: 10, y: 20 });
    expect(Object.keys(board?.nodes ?? {}).sort()).toEqual([frame.id, sticky.id, ids.text].sort());
    expect(Object.values(board?.nodes ?? {}).every((node) => typeof node.z === "string")).toBe(
      true,
    );
    expect(board).toMatchObject({ name: "From A", order: 5 });
    expect(Object.keys(ja.pages)).toEqual([ids.page]);
  });

  it("merges concurrent votes from different users", () => {
    const { doc: a, project: pa } = newProject();
    addBoard(pa, Board.parse(boardFixture), "user");
    const b = clone(a);
    const userA = UserId.parse(ids.user);
    const userB = UserId.parse("11111111-2222-4333-8444-555555555555");
    const votes = (p: ReturnType<typeof projectDoc>) =>
      p.boards.at(boardId)?.object("voting")?.record("votes")?.at(sticky.id);
    votes(pa)?.set(userA, 3, "user");
    votes(projectDoc(b))?.set(userB, 1, "user");
    sync(a, b);
    expect(projectDocToJSON(a)).toEqual(projectDocToJSON(b));
    expect(projectDocToJSON(a).boards[boardId]?.voting?.votes[sticky.id]).toEqual({
      [userA]: 3,
      [userB]: 1,
    });
  });

  it("converges page source docs with concurrent text edits", () => {
    const a = createPageSourceDoc(pageSourceFixture, "user");
    const b = clone(a);
    a.getText("html").insert(0, "<main>");
    b.getText("html").insert(b.getText("html").length, "</main>");
    a.getText("managedCss").insert(0, ".virta-a8f2k1m4{color:red}");
    sync(a, b);
    expect(pageSourceToJSON(a)).toEqual(pageSourceToJSON(b));
    expect(pageSourceToJSON(a).html).toBe("<main><h1>Hi</h1></main>");
  });
});
