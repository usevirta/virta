import {
  addBoard,
  addNode,
  addPage,
  BoardId,
  createPageSourceDoc,
  createProjectDoc,
  NodeId,
  Page,
  projectDoc,
  Vid,
} from "@virta/schema";
import { createFlow, createSnapshot } from "@virta/schema/ops";
import * as Y from "yjs";

export function flowFixture(ambiguous = false) {
  const root = createProjectDoc(
    {
      libraryPrefix: "shop",
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
    },
    "system",
  );
  const project = projectDoc(root);
  const board = BoardId.parse("board0000001");
  addBoard(
    project,
    { id: board, name: "Board", order: 0, nodes: {}, flows: {}, startingPoints: {} },
    "system",
  );
  const sources = new Map<string, Uint8Array>();
  const frame = (n: number) => NodeId.parse(`frame000000${n}`);
  for (const n of [1, 2]) {
    const page = Page.parse({
      id: `page0000000${n}`,
      name: "Café",
      sourceDocId: `00000000-0000-4000-8000-00000000000${n}`,
      kind: "screen",
      deterministic: false,
      attachments: [],
      meta: { tags: [] },
      datasets: {},
    });
    addPage(project, page, "system");
    const snapshot =
      n === 2
        ? createSnapshot(project, {
            pageId: page.id,
            name: "Paid",
            actions: [
              { t: "setValue", target: { vid: Vid.parse("abcdefgh") }, value: "private value" },
            ],
          })
        : null;
    addNode(
      project,
      board,
      {
        id: frame(n),
        type: "frame",
        pageId: page.id,
        snapshotId: snapshot?.id ?? null,
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        rotation: 0,
        locked: false,
        viewport: { width: 400, height: 300 },
        clip: true,
      },
      "system",
    );
    const html =
      n === 1
        ? '<a data-vid="aaaaaaaa">Next</a><button data-vid="bbbbbbbb">Pay</button><a href="old.html" data-vid="ffffffff">Old</a><button onclick="save()" data-vid="gggggggg">Save</button><div data-vid="cccccccc">Hover</div><div data-vid="dddddddd">Overlay</div>'
        : "<h1>Done</h1>";
    const source = createPageSourceDoc({ html }, "system");
    sources.set(page.sourceDocId, Y.encodeStateAsUpdate(source));
    source.destroy();
  }
  for (const vid of ["aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd", "ffffffff", "gggggggg"]) {
    createFlow(project, board, {
      from: { frameId: frame(1), vid: Vid.parse(vid) },
      to: { frameId: frame(2) },
      trigger: vid === "cccccccc" ? "hover" : "click",
      presentation: vid === "dddddddd" ? "overlay" : "navigate",
    });
  }
  if (ambiguous)
    createFlow(project, board, {
      from: { frameId: frame(1), vid: Vid.parse("aaaaaaaa") },
      to: { frameId: frame(1) },
    });
  createFlow(project, board, {
    from: { frameId: frame(1), vid: Vid.parse("eeeeeeee") },
    to: { action: "back" },
  });
  const state = Y.encodeStateAsUpdate(root);
  root.destroy();
  return {
    versionId: "db9f8788-89d1-445e-b1a3-4bed0a8533bb",
    root: { docId: "ad950fa6-f226-43c6-a9bf-593f97521a71", state },
    sources,
  };
}
