import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { addPage, DocId, NodeId, PageId } from "../index";
import { frameDataset, readPageDatasets, savePageDatasets, validDatasetName } from "./dataset-ops";
import { readFrameNode, setFrameDataset } from "./frame-ops";
import { BOARD, DESKTOP, frame, projectWith } from "./node-test-utils";

const PAGE = PageId.parse("page00000001");
const FRAME = NodeId.parse("frame0000001");

function setup() {
  const project = projectWith([frame("frame0000001", { pageId: PAGE })], [DESKTOP]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Receipt",
      sourceDocId: DocId.parse(crypto.randomUUID()),
      meta: { tags: [] },
      attachments: [],
      datasets: { Paid: { name: "Ada" } },
      kind: "email",
      deterministic: true,
    },
    "system",
  );
  return project;
}

describe("page datasets", () => {
  it("reads datasets sorted by name, skipping invalid entries", () => {
    const project = setup();
    const record = project.pages.at(PAGE)!.record("datasets")!;
    record.y.set("Broken", "not an object");
    record.y.set("Alpha", { name: "Bea" });
    expect(readPageDatasets(project, PAGE)).toEqual([
      { name: "Alpha", values: { name: "Bea" } },
      { name: "Paid", values: { name: "Ada" } },
    ]);
    // Read-time repair only: the invalid entry is still there.
    expect(record.y.get("Broken")).toBe("not an object");
  });

  it("adds, replaces and removes datasets in one undoable transaction", () => {
    const project = setup();
    const undo = new Y.UndoManager(project.pages.y, { trackedOrigins: new Set(["user"]) });
    expect(
      savePageDatasets(project, PAGE, {
        set: { Refunded: { name: "Cy", total: 12 }, Paid: { name: "Dee" } },
      }),
    ).toBe(true);
    undo.stopCapturing();
    expect(savePageDatasets(project, PAGE, { remove: ["Refunded"] })).toBe(true);
    expect(readPageDatasets(project, PAGE)).toEqual([{ name: "Paid", values: { name: "Dee" } }]);
    undo.undo();
    expect(readPageDatasets(project, PAGE).map((dataset) => dataset.name)).toEqual([
      "Paid",
      "Refunded",
    ]);
  });

  it("only writes the datasets it names", () => {
    const project = setup();
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(project.doc));
    // Another peer edits Paid while this one adds Draft: both survive the merge.
    const theirs = remote.getMap("pages").get(PAGE) as Y.Map<unknown>;
    (theirs.get("datasets") as Y.Map<unknown>).set("Paid", { name: "Remote" });
    savePageDatasets(project, PAGE, { set: { Draft: {} } });
    Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(remote));
    expect(readPageDatasets(project, PAGE)).toEqual([
      { name: "Draft", values: {} },
      { name: "Paid", values: { name: "Remote" } },
    ]);
  });

  it("rejects invalid names and values, and missing pages", () => {
    const project = setup();
    expect(savePageDatasets(project, PAGE, { set: { " padded": {} } })).toBe(false);
    expect(savePageDatasets(project, PAGE, { set: { "": {} } })).toBe(false);
    expect(
      savePageDatasets(project, PAGE, { set: { List: [] as unknown as Record<string, unknown> } }),
    ).toBe(false);
    expect(savePageDatasets(project, PageId.parse("page00000009"), { set: { A: {} } })).toBe(false);
    expect(validDatasetName("Paid")).toBe(true);
    expect(validDatasetName("x".repeat(81))).toBe(false);
  });
});

describe("frame dataset", () => {
  it("chooses the named dataset, falling back to the first", () => {
    const datasets = [
      { name: "A", values: { n: 1 } },
      { name: "B", values: { n: 2 } },
    ];
    expect(frameDataset(datasets, "B")?.name).toBe("B");
    expect(frameDataset(datasets, undefined)?.name).toBe("A");
    expect(frameDataset(datasets, "Gone")?.name).toBe("A");
    expect(frameDataset([], "A")).toBeNull();
  });

  it("renamed datasets carry the frames that show them", () => {
    const project = setup();
    setFrameDataset(project, BOARD, FRAME, "Paid");
    expect(
      savePageDatasets(project, PAGE, {
        remove: ["Paid"],
        set: { Settled: { name: "Ada" } },
        rename: { Paid: "Settled" },
      }),
    ).toBe(true);
    expect(readFrameNode(project, BOARD, FRAME)?.dataset).toBe("Settled");
    expect(readPageDatasets(project, PAGE).map((dataset) => dataset.name)).toEqual(["Settled"]);
  });

  it("stores the frame's choice and clears it", () => {
    const project = setup();
    expect(setFrameDataset(project, BOARD, FRAME, "Paid")).toBe(true);
    expect(readFrameNode(project, BOARD, FRAME)?.dataset).toBe("Paid");
    expect(setFrameDataset(project, BOARD, FRAME, undefined)).toBe(true);
    expect(readFrameNode(project, BOARD, FRAME)?.dataset).toBeUndefined();
  });
});
