import { afterEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { UserId } from "../doc/ids";
import { BOARD, frame, group, projectWith, testUndo } from "../ops/node-test-utils";
import { projectDoc, type ProjectDocAccessor } from "./project-doc";
import {
  changeVote,
  startVoting,
  endVoting,
  tallyVotes,
  startTimer,
  controlTimer,
  timeLeft,
  votingCandidates,
  votingChoices,
} from "./workshop-ops";

const a = UserId.parse("11111111-2222-4333-8444-555555555555"),
  b = UserId.parse("11111111-2222-4333-8444-555555555556");
const first = frame("frame0000001"),
  second = frame("frame0000002");
function board(project: ProjectDocAccessor) {
  const value = project.boards.at(BOARD);
  if (!value) throw new Error("Missing board");
  return value;
}
function replica(source: ProjectDocAccessor) {
  const copy = projectDoc(new Y.Doc());
  Y.applyUpdate(copy.doc, Y.encodeStateAsUpdate(source.doc));
  return copy;
}
afterEach(() => {
  vi.useRealTimers();
});
it("uses selected targets, then all stickies, then all nodes except groups", () => {
  const parent = group("group0000001");
  const section = { ...first, type: "section", role: "default", fill: "#fff" } as const;
  const sticky = {
    ...second,
    type: "sticky",
    color: "yellow",
    text: "Idea",
    parentId: section.id,
  } as const;
  const other = frame("frame0000003");
  const sibling = { ...sticky, id: frame("sticky000002").id, parentId: parent.id };
  const choices = votingChoices(board(projectWith([section, sticky, parent, sibling, other])));
  expect(votingCandidates(choices, [section.id, other.id]).map((n) => n.id)).toEqual([
    sticky.id,
    other.id,
  ]);
  expect(votingCandidates(choices, [parent.id]).map((n) => n.id)).toEqual([sibling.id]);
  expect(votingCandidates(choices, []).map((n) => n.id)).toEqual([sticky.id, sibling.id]);
  const plain = votingChoices(board(projectWith([first, parent, second])));
  expect(votingCandidates(plain, []).map((n) => n.id)).toEqual([first.id, second.id]);
});

it("limits each ballot across nodes, allows stacking and removes only own dots", () => {
  const project = projectWith([first, second]),
    target = board(project),
    undo = testUndo(project);
  expect(startVoting(target, [], 1)).toBe(false);
  expect(startVoting(target, [first.id, second.id], 2)).toBe(true);
  expect(startVoting(target, [second.id], 3)).toBe(false);
  expect(changeVote(target, a, first.id, 1)).toBe(true);
  expect(changeVote(target, a, first.id, 1)).toBe(true);
  expect(changeVote(target, a, second.id, 1)).toBe(false);
  expect(changeVote(target, b, first.id, -1)).toBe(false);
  expect(changeVote(target, b, first.id, 1)).toBe(true);
  expect(changeVote(target, a, first.id, -1)).toBe(true);
  expect(changeVote(target, a, second.id, 1)).toBe(true);
  endVoting(target);
  expect(changeVote(target, b, first.id, 1)).toBe(false);
  const result = target.get("voting");
  if (!result) throw new Error("Missing results");
  expect(tallyVotes(result)).toMatchObject({
    total: 3,
    totals: new Map([
      [first.id, 2],
      [second.id, 1],
    ]),
  });
  expect(undo.canUndo()).toBe(false);
  undo.destroy();
});
it("merges concurrent first dots and caps a split ballot before freezing results", () => {
  const project = projectWith([first, second]),
    target = board(project);
  startVoting(target, [first.id, second.id], 1);
  const copy = replica(project);
  changeVote(target, a, first.id, 1);
  changeVote(board(copy), a, second.id, 1);
  changeVote(board(copy), b, first.id, 1);
  Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(copy.doc));
  endVoting(target);
  changeVote(board(copy), b, first.id, -1);
  Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(copy.doc));
  expect(target.get("voting")?.votes).toEqual({ [first.id]: { [a]: 1, [b]: 1 }, [second.id]: {} });
});
it("syncs absolute deadlines, paused milliseconds, resume, expiry and reset", () => {
  vi.useFakeTimers();
  const project = projectWith([]),
    target = board(project);
  startTimer(target, a, 1, Date.now());
  vi.advanceTimersByTime(15321);
  const copy = replica(project);
  const left = () => {
    const timer = board(copy).get("timer");
    return timer && timeLeft(timer, Date.now());
  };
  expect(left()).toBe(44679);
  const sync = () => Y.applyUpdate(copy.doc, Y.encodeStateAsUpdate(project.doc));
  controlTimer(target, "pause", Date.now());
  sync();
  vi.advanceTimersByTime(80000);
  expect(left()).toBe(44679);
  controlTimer(target, "resume", Date.now());
  sync();
  vi.advanceTimersByTime(44680);
  expect(left()).toBe(0);
  controlTimer(target, "stop", Date.now());
  sync();
  expect(left()).toBeUndefined();
});
