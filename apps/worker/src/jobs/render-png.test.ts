import { randomUUID } from "node:crypto";
import { Action } from "@virta/schema";
import { createConnector, connectorSummary } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { MAX_PNG_BYTES, renderJob } from "@virta/schema/queues";
import { expect, it, vi } from "vitest";
import { boardPng } from "./board-png";
import { collectDom } from "./page-dom";
import { checkedPng, inspectReplay, renderProject } from "./render-png";
import type { Db } from "@virta/schema/db";

const key = { kid: "test", secret: "x".repeat(32) };
const db = {} as Db;
const owner = { projectId: randomUUID(), workspaceId: randomUUID() };
const node = frame("frame0000001", { x: 10, y: 15 });
it("limits PNG bytes before encoding", () => {
  expect(checkedPng(Buffer.from([1, 2, 3]))).toBe("AQID");
  expect(() => checkedPng(Buffer.alloc(MAX_PNG_BYTES + 1))).toThrow("too_large");
});
it("rejects expired jobs before loading any project data", async () => {
  const job = renderJob.parse({
    projectId: owner.projectId,
    requestId: randomUUID(),
    expiresAt: 1,
    request: { kind: "board.render", boardId: BOARD, nodeId: node.id },
  });
  expect(await renderProject(db, "https://render.example", key, job)).toEqual({
    failure: "timeout",
  });
});
it("crops by node bounds, scales large areas and excludes offscreen frames", async () => {
  const project = projectWith([node, frame("frame0000002", { x: 2000 })]);
  const capture = vi.fn().mockResolvedValue("AQID");
  try {
    const input = await boardPng(
      project,
      { kind: "board.render", boardId: BOARD, nodeId: node.id },
      capture,
      db,
      owner,
      "",
      key,
    );
    expect(input.html).toContain('viewBox="10 15 400 300"');
    expect(input.html).toContain("data:image/png;base64,AQID");
    const wide = await boardPng(
      project,
      { kind: "board.render", boardId: BOARD, area: { x: 5000, y: 0, w: 8192, h: 200 } },
      capture,
      db,
      owner,
      "",
      key,
    );
    expect(wide).toMatchObject({ width: 4096, height: 100 });
    expect(capture).toHaveBeenCalledTimes(1);
  } finally {
    project.doc.destroy();
  }
});

it("reports truncation only when another identified element exists", () => {
  const element = (vid: string) => ({
    getAttribute: (name: string) => (name === "data-vid" ? vid : null),
    getBoundingClientRect: () => ({ x: 1, y: 2, width: 3, height: 4 }),
    textContent: "Hello",
  });
  const list = [element("aaaaaaaa"), element(""), element("bbbbbbbb")];
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("NodeFilter", { SHOW_ELEMENT: 1 });
  vi.stubGlobal("document", {
    createTreeWalker: () => {
      const iterator = list.values();
      return { nextNode: () => iterator.next().value };
    },
  });
  try {
    expect(collectDom(1)).toMatchObject({ truncated: true, nodes: [{ vid: "aaaaaaaa" }] });
    expect(collectDom(2)).toMatchObject({
      truncated: false,
      nodes: [{ vid: "aaaaaaaa" }, { vid: "bbbbbbbb" }],
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("returns only valid fallback proposals, including those before a failed step", () => {
  const actions = [
    Action.parse({ t: "click", target: { vid: "aaaaaaaa", fallback: { css: "#cart" } } }),
    Action.parse({ t: "click", target: { vid: "bbbbbbbb" } }),
  ];
  const proposal = { actionIndex: 0, proposedVid: "cccccccc" };
  const repairs = JSON.stringify([
    proposal,
    { ...proposal, actionIndex: 1 },
    { ...proposal, proposedVid: "bad" },
  ]);
  expect(inspectReplay(actions, null, { repairs })).toEqual({
    failedActionIndex: null,
    repairs: [proposal],
  });
  expect(inspectReplay(actions, "missing", { repairs, actionIndex: "1" })).toEqual({
    failedActionIndex: 1,
    repairs: [proposal],
  });
  expect(() => inspectReplay(actions, null, {})).toThrow();
});

it("exports the shared bent path, caps, dashes and escaped label at its path fraction", async () => {
  const project = projectWith([]);
  const wire = createConnector(project, BOARD, {
    start: { x: 0, y: 0 },
    end: { x: 400, y: 0 },
    style: "curved",
    bend: { x: 0, y: 200 },
    labelPosition: 0.25,
    label: "A < B",
    startCap: "bar",
    endCap: "triangle",
    dashed: true,
  });
  const nodes = project.boards.at(BOARD)!.record("nodes")!;
  const summary = connectorSummary(nodes.y, nodes.at(wire.id)!.y)!;
  const result = await boardPng(
    project,
    { kind: "board.render", boardId: BOARD, nodeId: wire.id },
    vi.fn(),
    db,
    owner,
    "",
    key,
  );
  expect(result.html).toContain(`d="${summary.path}"`);
  expect(result.html).toContain('stroke-dasharray="14 10"');
  expect(result.html).toContain(
    `<foreignObject x="${summary.labelPoint.x - 300}" y="${summary.labelPoint.y - 60}"`,
  );
  expect(result.html).toContain("A &lt; B");
  expect(result.html.match(/<path /g)).toHaveLength(3);
  expect(result.height).toBeGreaterThan(200);
  project.doc.destroy();
});
