import { projectDoc, Snapshot } from "@virta/schema";
import { readSnapshot } from "@virta/schema/ops";
import { projectWith } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { acceptRepairs, editBrokenStep } from "./repair-actions";

it("rewrites the proposed target while retaining its fallback and removes the proposal", () => {
  const project = projectWith([]);
  const snapshot = Snapshot.parse({
    id: "snap00000001",
    pageId: "page00000001",
    name: "Checkout",
    actions: [
      { t: "wait", ms: 200 },
      { t: "click", target: { vid: "abcd1234", fallback: { text: "Next" } } },
    ],
    repair: [{ actionIndex: 1, proposedVid: "abcd5678" }],
  });
  project.snapshots.set(snapshot.id, snapshot, "user");
  editBrokenStep(project, snapshot.id, snapshot.actions, 0);
  const current = readSnapshot(project, snapshot.id)!;
  expect(current.repair?.[0]?.actionIndex).toBe(0);
  acceptRepairs(project, snapshot.id, snapshot.actions, current.repair!);
  expect(readSnapshot(project, snapshot.id)).toEqual(current);
  acceptRepairs(project, snapshot.id, current.actions, current.repair!);
  expect(readSnapshot(project, snapshot.id)).toMatchObject({
    actions: [{ t: "click", target: { vid: "abcd5678", fallback: { text: "Next" } } }],
  });
  expect(readSnapshot(project, snapshot.id)?.repair).toBeUndefined();
});

it("requires a target choice for an ambiguous drag and accepts each endpoint independently", () => {
  const project = projectWith([]);
  const snap = Snapshot.parse({
    id: "snap00000001",
    pageId: "page00000001",
    name: "Drag",
    actions: [
      {
        t: "drag",
        from: { vid: "abcd1234", fallback: { text: "One" } },
        to: { vid: "abcd2345", fallback: { text: "Two" } },
      },
    ],
    repair: [
      { actionIndex: 0, proposedVid: "abcd5678" },
      { actionIndex: 0, proposedVid: "abcd6789" },
    ],
  });
  project.snapshots.set(snap.id, snap, "system");
  acceptRepairs(project, snap.id, snap.actions, snap.repair!);
  expect(readSnapshot(project, snap.id)).toEqual(snap);
  acceptRepairs(
    project,
    snap.id,
    snap.actions,
    snap.repair!.map((proposal, index) => ({
      ...proposal,
      targetIndex: index,
      proposalIndex: index,
    })),
  );
  expect(readSnapshot(project, snap.id)?.actions).toMatchObject([
    { from: { vid: "abcd5678" }, to: { vid: "abcd6789" } },
  ]);
  expect(readSnapshot(project, snap.id)?.repair).toBeUndefined();
});

it("converges on a single action when two disconnected reviewers accept the same proposal", () => {
  const first = projectWith([]);
  const snap = Snapshot.parse({
    id: "snap00000001",
    pageId: "page00000001",
    name: "Cart",
    actions: [{ t: "click", target: { vid: "abcd1234", fallback: { text: "Cart" } } }],
    repair: [{ actionIndex: 0, proposedVid: "abcd5678" }],
  });
  first.snapshots.set(snap.id, snap, "system");
  const second = projectDoc(new Y.Doc());
  Y.applyUpdate(second.doc, Y.encodeStateAsUpdate(first.doc));
  for (const project of [first, second])
    acceptRepairs(project, snap.id, snap.actions, snap.repair!);
  Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(second.doc));
  Y.applyUpdate(second.doc, Y.encodeStateAsUpdate(first.doc));
  expect(readSnapshot(first, snap.id)).toEqual(readSnapshot(second, snap.id));
  expect(readSnapshot(first, snap.id)?.actions).toEqual([
    { t: "click", target: { vid: "abcd5678", fallback: { text: "Cart" } } },
  ]);
});

it.each(["accept", "replace", "remove"])(
  "keeps a disconnected append on both peers after %s",
  (operation) => {
    const first = projectWith([]);
    const snap = Snapshot.parse({
      id: "snap00000001",
      pageId: "page00000001",
      name: "Cart",
      actions: [{ t: "click", target: { vid: "abcd1234", fallback: { text: "Cart" } } }],
      repair: [{ actionIndex: 0, proposedVid: "abcd5678" }],
    });
    first.snapshots.set(snap.id, snap, "system");
    const second = projectDoc(new Y.Doc());
    Y.applyUpdate(second.doc, Y.encodeStateAsUpdate(first.doc));
    const appended = { t: "wait", ms: 100 };
    second.snapshots.at(snap.id)!.objects("actions")!.push([appended], "user");
    const proposal = snap.repair![0]!;
    if (operation === "accept") acceptRepairs(first, snap.id, snap.actions, [proposal]);
    else
      editBrokenStep(
        first,
        snap.id,
        snap.actions,
        0,
        operation === "replace" ? { targetIndex: 0, vid: proposal.proposedVid } : undefined,
      );
    Y.applyUpdate(first.doc, Y.encodeStateAsUpdate(second.doc));
    Y.applyUpdate(second.doc, Y.encodeStateAsUpdate(first.doc));
    for (const project of [first, second]) {
      expect(readSnapshot(project, snap.id)?.actions).toEqual([
        ...(operation === "remove"
          ? []
          : [{ t: "click", target: { vid: proposal.proposedVid, fallback: { text: "Cart" } } }]),
        appended,
      ]);
    }
  },
);
