import { addPage, DocId, NodeId, PageId, Vid } from "@virta/schema";
import { createFlow, createSnapshot } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { findOrphanedRefs, orphanRefKey } from "@virta/schema/vid";
import { afterEach, describe, expect, it } from "vitest";
import {
  dismissOrphanedRef,
  orphanRegistry,
  pageOrphansOf,
  reportPageVids,
  resetLostVids,
} from "./orphans";

const PAGE = PageId.parse("page00000001");
const A = NodeId.parse("frame0000001");
const B = NodeId.parse("frame0000002");
const LOST = Vid.parse("a1b2c3d4");

afterEach(() => {
  resetLostVids();
});

describe("app orphan registry", () => {
  it("collects flows and snapshot actions", () => {
    const project = projectWith([frame(A, { pageId: PAGE }), frame(B, { x: 600 })]);
    addPage(
      project,
      {
        id: PAGE,
        name: "Cart",
        sourceDocId: DocId.parse("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),
        meta: { tags: [] },
        attachments: [],
        datasets: {},
        kind: "screen",
        deterministic: true,
      },
      "system",
    );
    createFlow(project, BOARD, { from: { frameId: A, vid: LOST }, to: { frameId: B } });
    createSnapshot(project, {
      pageId: PAGE,
      name: "Filled",
      actions: [{ t: "click", target: { vid: LOST } }],
    });
    const refs = findOrphanedRefs(PAGE, new Set([LOST]), { project, registry: orphanRegistry });
    expect(refs.map((ref) => ref.kind)).toEqual(["flow", "snapshot-action"]);
  });
});

describe("lost vids", () => {
  const ref = (vid: string, id = "flow00000001") => ({ kind: "flow", id, vid, boardId: BOARD });

  it("adds lost vids and drops those that came back", () => {
    reportPageVids(PAGE, ["aaaa0001", "aaaa0002"], new Set(["keepkeep"]));
    expect([...pageOrphansOf(PAGE).lost].sort()).toEqual(["aaaa0001", "aaaa0002"]);
    reportPageVids(PAGE, ["aaaa0003"], new Set(["aaaa0001"]));
    expect([...pageOrphansOf(PAGE).lost].sort()).toEqual(["aaaa0002", "aaaa0003"]);
    expect(pageOrphansOf("page00000002").lost.size).toBe(0);
  });

  it("dismisses one reference, not every reference to its vid", () => {
    reportPageVids(PAGE, ["aaaa0001"], new Set());
    dismissOrphanedRef(PAGE, ref("aaaa0001"));
    const { dismissed } = pageOrphansOf(PAGE);
    expect(dismissed.has(orphanRefKey(ref("aaaa0001")))).toBe(true);
    expect(dismissed.has(orphanRefKey(ref("aaaa0001", "flow00000002")))).toBe(false);
    // The vid came back: its dismissed references are forgotten with it.
    reportPageVids(PAGE, ["aaaa0002"], new Set(["aaaa0001"]));
    expect(pageOrphansOf(PAGE).dismissed.size).toBe(0);
  });
});
