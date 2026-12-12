import { expect, it } from "vitest";
import * as Y from "yjs";
import {
  addNode,
  projectDoc,
  ConflictError,
  DocId,
  ForbiddenError,
  newId,
  OrphanedRefsError,
  ValidationError,
  type PageSource,
  type NodeId,
} from "../index";
import { createFlow, readFlows } from "../ops/flow-ops";
import { BOARD, DESKTOP, MOBILE, TABLET, emptyProject, testUndo } from "../ops/node-test-utils";
import {
  adoptWireframeProposal,
  proposalDeletionReview,
  markWireframe,
  updateWireframe,
} from "../ydoc/wireframe-ops";
import {
  assertNoProposalOrphans,
  prepareProposal,
  planProposalSources,
  publishProposal,
  type ProposalInput,
} from "./proposal";
import { locateWireframe } from "./read-model";

function fixture() {
  const project = emptyProject([MOBILE, DESKTOP, TABLET]);
  const base = { x: 100, y: 50, w: 500, h: 800, rotation: 0, locked: false, fill: "#fff" };
  const sectionId = addNode(
    project,
    BOARD,
    { ...base, type: "section", role: "default", id: newId<"NodeId">() },
    "user",
  ).id;
  markWireframe(project, BOARD, sectionId, true);
  updateWireframe(project, BOARD, sectionId, { dataset: { customer: "Ada" }, pageKind: "email" });
  function shape(parentId: NodeId, screen?: { key: string; breakpointId: string }) {
    return addNode(
      project,
      BOARD,
      {
        ...base,
        type: "shape",
        shape: "rect",
        parentId,
        stroke: "#000",
        strokeWidth: 1,
        id: newId<"NodeId">(),
        ...(screen ? { screen } : { semantic: "button" as const }),
      },
      "user",
    ).id;
  }
  const home = shape(sectionId, { key: "Home", breakpointId: "mobile" });
  const block = shape(home);
  const next = shape(sectionId, { key: "Next", breakpointId: "mobile" });
  for (const key of ["Home", "Next"]) shape(sectionId, { key, breakpointId: "desktop" });
  shape(sectionId, { key: "Next", breakpointId: "tablet" });
  const link = addNode(
    project,
    BOARD,
    {
      ...base,
      type: "connector",
      id: newId<"NodeId">(),
      start: { nodeId: block, x: 0, y: 0 },
      end: { nodeId: next, x: 0, y: 0 },
      style: "straight",
      startCap: "none",
      endCap: "arrow",
      stroke: "#000",
      dashed: false,
      trigger: "hover",
    },
    "user",
  ).id;
  const pages = [
    { screenKey: "Next", html: "<p>Next</p>", css: "" },
    {
      screenKey: "Home",
      html: `<button id="go" DATA-WF='${block}'>Go</button>`,
      css: "button{}",
      js: "go()",
    },
  ];
  const input: ProposalInput = { sectionId, mode: "side-by-side", pages };
  const current = new Map<DocId, PageSource>();
  function run(request = input) {
    const ready = prepareProposal(project, request);
    if (ready.status !== "ready") throw new Error("Unexpected confirmation");
    const sources = planProposalSources(ready, current);
    const ids = new Map<string, DocId>();
    for (const { screenKey, source } of sources) {
      const id = ready.existing.get(screenKey)?.sourceDocId ?? DocId.parse(crypto.randomUUID());
      ids.set(screenKey, id);
      current.set(id, source);
    }
    return publishProposal(project, ready, sources, ids, "user");
  }
  return { project, sectionId, link, pages, input, current, run };
}

it("places A, B and C in separate rows with attached proposal connectors and one frame per sketch", () => {
  const { project, sectionId, run } = fixture();
  const results = [run(), run(), run()];
  const { nodes, meta, section } = locateWireframe(project, sectionId);
  expect(meta.proposals.map((p) => p.label)).toEqual(["A", "B", "C"]);
  let bottom = section.y - 1;
  for (const result of results) {
    expect(result.pages.map((p) => [p.screenKey, p.frameIds.length])).toEqual([
      ["Home", 2],
      ["Next", 3],
    ]);
    const frames = result.pages.flatMap((p) => p.frameIds.map((id) => nodes.get(id)!));
    let right = section.x + section.w;
    for (const frame of frames) {
      expect(frame.x).toBeGreaterThan(right);
      expect(frame.y).toBeGreaterThan(bottom);
      expect(frame.y).toBe(frames[0]!.y);
      expect(frame).toMatchObject({ dataset: "wireframe" });
      right = frame.x + frame.w;
    }
    bottom = Math.max(...frames.map((f) => f.y + f.h));
    const connector = Object.values(nodes.toJSON()).find(
      (n) => n.type === "connector" && n.proposalId === result.proposalId,
    );
    expect(connector).toMatchObject({
      dashed: true,
      start: { nodeId: sectionId },
      end: { nodeId: frames[0]!.id },
    });
    expect(project.pages.get(result.pages[0]!.pageId)).toMatchObject({
      kind: "email",
      datasets: { wireframe: { customer: "Ada" } },
      origin: {
        proposalId: result.proposalId,
        screenKey: "Home",
        detached: false,
        wireframeSectionId: sectionId,
      },
    });
  }
});

it("reconciles markers across shared breakpoints and replaces only this proposal's generated flows", () => {
  const { run, input, project, current, link, pages } = fixture();
  const a = run();
  const flows = readFlows(project, BOARD);
  expect(flows).toHaveLength(2);
  const vid = flows[0]!.from.vid;
  for (const [i, id] of a.flowIds.entries()) {
    expect(flows.find((f) => f.id === id)).toMatchObject({
      trigger: "hover",
      wireframeConnectorId: link,
      from: { frameId: a.pages[0]!.frameIds[i], vid },
      to: { frameId: a.pages[1]!.frameIds[i] },
    });
  }
  const source = project.pages.get(a.pages[0]!.pageId)!.sourceDocId;
  expect(current.get(source)!.html).not.toMatch(/data-wf/i);
  const manual = createFlow(project, BOARD, { from: flows[0]!.from, to: flows[0]!.to })!;
  const b = run();
  const replace = { ...input, mode: "replace" as const, proposalId: a.proposalId };
  pages[1]!.html = pages[1]!.html.replace("Go", "Continue");
  const updated = run(replace);
  expect(updated.pages).toEqual(a.pages);
  expect(current.get(source)!.html).toContain(vid);
  expect(updated.flowIds).toHaveLength(2);
  expect(
    readFlows(project, BOARD)
      .map((f) => f.id)
      .sort(),
  ).toEqual([manual, ...b.flowIds, ...updated.flowIds].sort());
  pages[1]!.html = "<button>Other</button>";
  expect(run(replace)).toMatchObject({ unlinkedConnectorIds: [link], flowIds: [] });
});

it("requires confirmation for any detached page and resets its origin on force", () => {
  const { project, input, run } = fixture();
  const a = run();
  const page = project.pages.at(a.pages[1]!.pageId)!;
  page.set("origin", { ...page.get("origin")!, detached: true }, "user");
  const request = { ...input, mode: "replace" as const, proposalId: a.proposalId };
  expect(prepareProposal(project, request).status).toBe("confirmation-required");
  run({ ...request, force: true });
  expect(page.get("origin")?.detached).toBe(false);
});

it("rejects missing, duplicate and unknown keys before writes", () => {
  const { project, input, pages } = fixture();
  for (const bad of [
    pages.slice(1),
    [pages[0]!, pages[0]!],
    [pages[1]!, { ...pages[0]!, screenKey: "Extra" }],
  ]) {
    expect(() => prepareProposal(project, { ...input, pages: bad })).toThrow(ValidationError);
  }
  expect(project.pages.ids()).toEqual([]);
});

it("keeps a row together below an obstacle and preserves marker-like text in scripts", () => {
  const { project, sectionId, run, pages, current } = fixture();
  addNode(
    project,
    BOARD,
    {
      id: newId<"NodeId">(),
      type: "section",
      role: "default",
      x: 1800,
      y: 300,
      w: 400,
      h: 1200,
      locked: false,
      rotation: 0,
      fill: "#fff",
    },
    "user",
  );
  const script = `<script>const text = '<p data-wf="keep">'</script>`;
  pages[0]!.html = script + "<p data-wf=unused>Next</p>";
  const result = run();
  const { nodes } = locateWireframe(project, sectionId);
  expect(nodes.get(result.pages[0]!.frameIds[0]!)!.y).toBeGreaterThan(1500);
  const page = project.pages.get(result.pages[1]!.pageId)!;
  const html = current.get(page.sourceDocId)!.html;
  expect(html).toContain(script);
  expect(html).not.toContain("unused");
});

it("rejects a replace when the screen keys of the section changed, before asking for confirmation", () => {
  const { project, input, run, sectionId } = fixture();
  const a = run();
  const page = project.pages.at(a.pages[0]!.pageId)!;
  page.set("origin", { ...page.get("origin")!, detached: true }, "user");
  const base = { x: 0, y: 0, w: 10, h: 10, rotation: 0, locked: false, fill: "#fff" };
  addNode(
    project,
    BOARD,
    {
      ...base,
      type: "shape",
      shape: "rect",
      parentId: sectionId,
      stroke: "#000",
      strokeWidth: 1,
      id: newId<"NodeId">(),
      screen: { key: "Extra", breakpointId: "mobile" },
    },
    "user",
  );
  const request = {
    ...input,
    mode: "replace" as const,
    proposalId: a.proposalId,
    pages: [...input.pages, { screenKey: "Extra", html: "<p>x</p>", css: "" }],
  };
  expect(() => prepareProposal(project, request)).toThrow(ConflictError);
  expect(() => prepareProposal(project, request)).toThrow(/Screen keys changed/);
});

it("blocks a replace that drops a vid a manual flow points at unless forced, and ignores generated flows", () => {
  const { run, input, project, pages, current } = fixture();
  const a = run();
  const flows = readFlows(project, BOARD);
  const manual = createFlow(project, BOARD, { from: flows[0]!.from, to: flows[0]!.to })!;
  const replace = { ...input, mode: "replace" as const, proposalId: a.proposalId };
  pages[1]!.html = "<button>Other</button>";
  const check = (request: ProposalInput, current: Map<DocId, PageSource>) => {
    const ready = prepareProposal(project, request);
    if (ready.status !== "ready") throw new Error("Unexpected confirmation");
    assertNoProposalOrphans(project, ready, planProposalSources(ready, current));
  };
  let refs: string[] = [];
  try {
    check(replace, current);
  } catch (error) {
    if (error instanceof OrphanedRefsError) refs = error.refs;
  }
  expect(refs).toEqual([`flow:${manual}`]);
  expect(() => check({ ...replace, force: true }, current)).not.toThrow();
});

it("reports a breakpoint added after the first generation as unlinked", () => {
  const { project, input, run, sectionId, link } = fixture();
  const a = run();
  const base = { x: 0, y: 0, w: 10, h: 10, rotation: 0, locked: false, fill: "#fff" };
  addNode(
    project,
    BOARD,
    {
      ...base,
      type: "shape",
      shape: "rect",
      parentId: sectionId,
      stroke: "#000",
      strokeWidth: 1,
      id: newId<"NodeId">(),
      screen: { key: "Home", breakpointId: "tablet" },
    },
    "user",
  );
  const result = run({ ...input, mode: "replace", proposalId: a.proposalId });
  expect(result.unlinkedConnectorIds).toEqual([link]);
  expect(result.flowIds).toHaveLength(2);
});

it.each(["archive", "delete"] as const)(
  "adopts one proposal and applies %s only to the other active proposals",
  (action) => {
    const { project, sectionId, run } = fixture();
    const first = run();
    const read = () => locateWireframe(project, sectionId, BOARD).meta.proposals;
    const context = { project, role: "editor" as const };
    adoptWireframeProposal(context, BOARD, sectionId, first.proposalId, read());
    const chosen = run();
    const other = run();
    const page = project.pages.at(chosen.pages[0]!.pageId)!;
    const origin = { ...page.get("origin")!, detached: true };
    page.set("origin", origin, "user");
    const undo = testUndo(project);
    const before = read();
    adoptWireframeProposal(
      context,
      BOARD,
      sectionId,
      chosen.proposalId,
      read(),
      action,
      proposalDeletionReview(project, read(), chosen.proposalId).revision,
    );
    expect(read().map((p) => [p.label, p.status])).toEqual([
      ["A", "archived"],
      ["B", "adopted"],
      ...(action === "archive" ? [["C", "archived"]] : []),
    ]);
    const { nodes } = locateWireframe(project, sectionId);
    for (const result of [first, chosen, other]) {
      for (const row of result.pages) {
        expect(project.pages.has(row.pageId)).toBe(result !== other || action === "archive");
        for (const id of row.frameIds) expect(nodes.has(id)).toBe(result === chosen);
      }
    }
    expect(page.get("origin")).toEqual(origin);
    expect(nodes.ids().flatMap((id) => nodes.at(id)?.y.get("proposalId") ?? [])).toEqual([
      chosen.proposalId,
    ]);
    expect(
      readFlows(project, BOARD)
        .map((f) => f.id)
        .sort(),
    ).toEqual(chosen.flowIds.sort());
    const after = read();
    expect(undo.undo()).toBe(true);
    expect(read()).toEqual(before);
    expect(project.pages.has(other.pages[0]!.pageId)).toBe(true);
    expect(nodes.has(other.pages[0]!.frameIds[0]!)).toBe(true);
    expect(undo.redo()).toBe(true);
    expect(read()).toEqual(after);
    expect(project.pages.has(other.pages[0]!.pageId)).toBe(action === "archive");
    expect(nodes.has(other.pages[0]!.frameIds[0]!)).toBe(false);
    undo.destroy();
  },
);

it("refuses a stale delete confirmation without changing the board", () => {
  const { project, sectionId, run } = fixture();
  const chosen = run();
  const reviewed = locateWireframe(project, sectionId).meta.proposals;
  const other = run();
  expect(() =>
    adoptWireframeProposal(
      { project, role: "editor" },
      BOARD,
      sectionId,
      chosen.proposalId,
      reviewed,
      "delete",
    ),
  ).toThrow(ConflictError);
  expect(project.pages.has(other.pages[0]!.pageId)).toBe(true);
  expect(locateWireframe(project, sectionId).meta.proposals.map((p) => p.status)).toEqual([
    "active",
    "active",
  ]);
});

it("guards adoption and validates page ownership before removing any frames", () => {
  const { project, sectionId, run } = fixture();
  const chosen = run();
  const other = run();
  const { meta, nodes } = locateWireframe(project, sectionId);
  const adopt = (role: "editor" | "viewer") =>
    adoptWireframeProposal(
      { project, role },
      BOARD,
      sectionId,
      chosen.proposalId,
      meta.proposals,
      "delete",
      proposalDeletionReview(project, meta.proposals, chosen.proposalId).revision,
    );
  expect(() => adopt("viewer")).toThrow(ForbiddenError);
  const page = project.pages.at(other.pages[1]!.pageId)!;
  page.set("origin", { ...page.get("origin")!, proposalId: chosen.proposalId }, "user");
  expect(() => adopt("editor")).toThrow(ConflictError);
  expect(project.pages.has(other.pages[0]!.pageId)).toBe(true);
  expect(nodes.has(other.pages[0]!.frameIds[0]!)).toBe(true);
  expect(locateWireframe(project, sectionId).meta.proposals).toEqual(meta.proposals);
});

it("converges on one adoption with stable unique entries across two clients", () => {
  const { project, sectionId, run } = fixture();
  const a = run();
  const b = run();
  const peer = projectDoc(new Y.Doc());
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(project.doc));
  const read = (client = project) => locateWireframe(client, sectionId).meta;
  const reviewed = read().proposals;
  adoptWireframeProposal({ project, role: "editor" }, BOARD, sectionId, a.proposalId, reviewed);
  adoptWireframeProposal(
    { project: peer, role: "editor" },
    BOARD,
    sectionId,
    b.proposalId,
    reviewed,
  );
  const c = run();
  const left = Y.encodeStateAsUpdate(project.doc);
  const right = Y.encodeStateAsUpdate(peer.doc);
  Y.applyUpdate(project.doc, right);
  Y.applyUpdate(peer.doc, left);
  const result = read();
  expect(read(peer)).toEqual(result);
  expect(result.proposals.map((p) => p.id)).toEqual([a.proposalId, b.proposalId, c.proposalId]);
  expect(result.proposals.filter((p) => p.status === "adopted").map((p) => p.id)).toEqual([
    result.adoption!.adoptedId,
  ]);
  expect(result.proposals[2]?.status).toBe("active");
});

it.each(["detach", "edit"])("requires a fresh deletion review after a page %s", (change) => {
  const { project, sectionId, run } = fixture();
  const chosen = run();
  const other = run();
  const reviewed = locateWireframe(project, sectionId).meta.proposals;
  const review = () => proposalDeletionReview(project, reviewed, chosen.proposalId).revision;
  const adopt = (revision: string) =>
    adoptWireframeProposal(
      { project, role: "editor" },
      BOARD,
      sectionId,
      chosen.proposalId,
      reviewed,
      "delete",
      revision,
    );
  const page = project.pages.at(other.pages[1]!.pageId)!;
  const before = review();
  if (change === "detach") page.set("origin", { ...page.get("origin")!, detached: true }, "system");
  else page.set("name", "Updated", "user");
  expect(() => adopt(before)).toThrow(ConflictError);
  expect(project.pages.has(other.pages[0]!.pageId)).toBe(true);
  adopt(review());
  expect(project.pages.has(other.pages[0]!.pageId)).toBe(false);
});
