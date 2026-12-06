import { PageId, SnapshotId, type Snapshot } from "@virta/schema";
import { projectWith } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import { readSnapshotReplay } from "./frame-props";
import { repairToWrite, writeSnapshotRepair } from "./snapshot-repair";
import type { FrameSnapshotResult } from "./FrameHost";

const PAGE = PageId.parse("page00000001");
const SNAP = SnapshotId.parse("snap00000001");

const snapshot: Snapshot = {
  id: SNAP,
  pageId: PAGE,
  name: "Checked",
  actions: [
    { t: "check", target: { vid: "a1b2c3d4", fallback: { text: "Terms" } }, checked: true },
  ],
};

const result = (patch: Partial<FrameSnapshotResult> = {}): FrameSnapshotResult => ({
  snapshot: { seed: SNAP, deterministic: false, actions: snapshot.actions },
  repairs: [{ actionIndex: 0, proposedVid: "b1b2c3d4" }],
  ...patch,
});

describe("repairToWrite", () => {
  it("stores the repairs of a replay of the stored actions", () => {
    expect(repairToWrite(result(), SNAP, snapshot)).toEqual({
      repair: [{ actionIndex: 0, proposedVid: "b1b2c3d4" }],
    });
  });

  it("writes nothing when the stored repairs are the same", () => {
    const stored = { ...snapshot, repair: [{ actionIndex: 0, proposedVid: "b1b2c3d4" }] };
    expect(repairToWrite(result(), SNAP, stored as Snapshot)).toBeNull();
    expect(repairToWrite(result({ repairs: [] }), SNAP, snapshot)).toBeNull();
  });

  it("clears stored repairs a replay no longer needs", () => {
    const stored = { ...snapshot, repair: [{ actionIndex: 0, proposedVid: "b1b2c3d4" }] };
    expect(repairToWrite(result({ repairs: [] }), SNAP, stored as Snapshot)).toEqual({
      repair: undefined,
    });
  });

  it("ignores replays of another snapshot or of other actions", () => {
    const other = result({ snapshot: { seed: "snap00000002", deterministic: false, actions: [] } });
    expect(repairToWrite(other, SNAP, snapshot)).toBeNull();
    const stale = result({ snapshot: { seed: SNAP, deterministic: false, actions: [] } });
    expect(repairToWrite(stale, SNAP, snapshot)).toBeNull();
  });

  it("drops proposals for actions the snapshot does not have or that cannot take them", () => {
    const stored: Snapshot = {
      ...snapshot,
      actions: [
        ...snapshot.actions,
        { t: "click", target: { vid: "d1d2d3d4" } },
        {
          t: "wait",
          for: { target: { vid: "e1e2e3e4", fallback: { css: "p" } }, state: "exists" },
        },
      ],
    };
    const forged = result({
      snapshot: { seed: SNAP, deterministic: false, actions: stored.actions },
      repairs: [
        { actionIndex: 0, proposedVid: "a1b2c3d4" },
        { actionIndex: 1, proposedVid: "c1c2c3c4" },
        { actionIndex: 2, proposedVid: "c1c2c3c4" },
        { actionIndex: 3, proposedVid: "c1c2c3c4" },
      ],
    });
    // The same vid as the target, a target without fallback, an index past the actions.
    expect(repairToWrite(forged, SNAP, stored)).toEqual({
      repair: [{ actionIndex: 2, proposedVid: "c1c2c3c4" }],
    });
  });

  it("drops proposals that are not vids", () => {
    const forged = result({
      repairs: [
        { actionIndex: 0, proposedVid: "<script>" },
        { actionIndex: 0, proposedVid: "c1c2c3c4" },
      ],
    });
    expect(repairToWrite(forged, SNAP, snapshot)).toEqual({
      repair: [{ actionIndex: 0, proposedVid: "c1c2c3c4" }],
    });
  });
});

describe("writeSnapshotRepair", () => {
  it("writes the repairs into the snapshot of the project document, then clears them", () => {
    const project = projectWith([]);
    project.snapshots.set(SNAP, snapshot, "system");
    const write = repairToWrite(result(), SNAP, snapshot);
    writeSnapshotRepair(project, SNAP, write?.repair);
    expect(readSnapshotReplay(project, SNAP, PAGE)?.repair).toEqual([
      { actionIndex: 0, proposedVid: "b1b2c3d4" },
    ]);
    writeSnapshotRepair(project, SNAP, undefined);
    expect(project.snapshots.get(SNAP)).toEqual(snapshot);
  });

  it("reads a snapshot only for the frame's own page", () => {
    const project = projectWith([]);
    project.snapshots.set(SNAP, snapshot, "system");
    expect(readSnapshotReplay(project, SNAP, PageId.parse("page00000002"))).toBeNull();
    expect(readSnapshotReplay(project, null, PAGE)).toBeNull();
  });
});
