import "reflect-metadata";
import { randomUUID } from "node:crypto";
import {
  BoardId,
  CreateLink,
  NodeId,
  projectDoc,
  UserId,
  workshopTimer,
  workshopVote,
} from "@virta/schema";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { ownsComment } from "../comments/comments.service";
import { createdLink } from "./collaboration.controller";
import { applyWorkshop } from "./workshop.service";

const user = UserId.parse(randomUUID()),
  other = UserId.parse(randomUUID());
it("allows only agent comments of this owner to be edited or deleted by an agent", () => {
  expect(ownsComment({ authorId: user, authorKind: "agent" }, user, "agent")).toBe(true);
  expect(ownsComment({ authorId: user, authorKind: "user" }, user, "agent")).toBe(false);
  expect(ownsComment({ authorId: other, authorKind: "agent" }, user, "agent")).toBe(false);
});
it("defaults anonymous comments off and warns on opt-in", () => {
  const { allowAnonymous } = CreateLink.parse({ permission: "comment" });
  expect(createdLink("https://example.org", "token", allowAnonymous)).toEqual({
    url: "https://example.org/s#token",
  });
  expect(createdLink("https://example.org", "token", true).warning).toContain("without signing in");
});
const boardId = BoardId.parse("board0000001"),
  sectionId = NodeId.parse("section00001"),
  nodeId = NodeId.parse("sticky000001");
function fixture() {
  const root = projectDoc(new Y.Doc());
  const box = { x: 0, y: 0, w: 200, h: 200, rotation: 0, locked: false };
  root.boards.set(
    boardId,
    {
      id: boardId,
      name: "Workshop",
      order: 0,
      flows: {},
      startingPoints: {},
      nodes: {
        [sectionId]: { ...box, id: sectionId, type: "section", role: "default", fill: "#fff" },
        [nodeId]: {
          ...box,
          id: nodeId,
          type: "sticky",
          parentId: sectionId,
          text: "Idea",
          color: "yellow",
        },
      },
    },
    "system",
  );
  const board = root.boards.at(boardId);
  if (!board) throw new Error("Missing board");
  return board;
}
it("caps each voter separately and shows only their own dots until close", () => {
  const board = fixture();
  const target = { kind: "vote", boardId, sectionId } as const;
  const vote = { ...target, action: "vote", nodeId } as const;
  applyWorkshop(board, user, { ...target, action: "start" }, 0);
  for (let count = 1; count <= 5; count++)
    expect(applyWorkshop(board, user, vote, 0)).toMatchObject({ total: count });
  expect(() => applyWorkshop(board, user, vote, 0)).toThrow();
  expect(applyWorkshop(board, other, vote, 0)).toMatchObject({ total: 1, totals: { [nodeId]: 1 } });
  expect(applyWorkshop(board, user, { ...target, action: "end" }, 0)).toMatchObject({
    total: 6,
    active: false,
  });
  expect(() => applyWorkshop(board, user, vote, 0)).toThrow();
});
it("starts a board vote with the selected targets and dot limit", () => {
  const board = fixture();
  const start = { boardId, action: "start", selectedIds: [nodeId], votesPerUser: 1 } as const;
  expect(applyWorkshop(board, user, { kind: "vote", ...workshopVote.parse(start) }, 0)).toEqual({
    active: true,
    total: 0,
    totals: { [nodeId]: 0 },
    votesPerUser: 1,
  });
  const vote = { kind: "vote", boardId, action: "vote", nodeId } as const;
  applyWorkshop(board, user, vote, 0);
  expect(() => applyWorkshop(board, user, vote, 0)).toThrow();
  for (const votesPerUser of [0, 1.5, 13])
    expect(workshopVote.safeParse({ ...start, votesPerUser }).success).toBe(false);
  expect(workshopVote.safeParse({ ...start, votesPerUser: 12 }).success).toBe(true);
});

it("accepts only whole minutes from one to 120", () => {
  for (const seconds of [0, 45, 90, 7201, 7260])
    expect(workshopTimer.safeParse({ boardId, action: "start", seconds }).success).toBe(false);
  for (const seconds of [60, 7200])
    expect(workshopTimer.safeParse({ boardId, action: "start", seconds }).success).toBe(true);
});

it("pauses and resumes a shared timer with second precision", () => {
  const board = fixture();
  applyWorkshop(board, user, { kind: "timer", boardId, action: "start", seconds: 60 }, 0);
  expect(
    applyWorkshop(board, other, { kind: "timer", boardId, action: "pause" }, 1000),
  ).toMatchObject({
    timer: { durationMs: 59000, endsAt: null, startedBy: user },
  });
  expect(() =>
    applyWorkshop(board, user, { kind: "timer", boardId, action: "pause" }, 2000),
  ).toThrow();
  expect(
    applyWorkshop(board, other, { kind: "timer", boardId, action: "start" }, 3000),
  ).toMatchObject({
    timer: { endsAt: new Date(62000).toISOString() },
  });
  expect(applyWorkshop(board, user, { kind: "timer", boardId, action: "stop" }, 4000)).toEqual({
    timer: null,
  });
});
