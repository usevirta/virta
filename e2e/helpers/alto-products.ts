import { expect } from "@playwright/test";
import type { projectDocToJSON } from "@virta/schema";

export function checkAltoProducts(
  {
    boards,
    pages,
    tokens,
    snapshots,
  }: Pick<ReturnType<typeof projectDocToJSON>, "boards" | "pages" | "tokens" | "snapshots">,
  sources: Record<string, string>,
) {
  expect(Object.keys(tokens.collections)).toHaveLength(7);
  expect(Object.values(tokens.collections).flatMap((c) => Object.values(c.variables))).toHaveLength(
    63,
  );
  for (const [name, count, starts, links] of [
    ["Design system", 11, 0, 0],
    ["Alto · Booking app", 15, 2, 45],
    ["Alto · Guide dashboard", 6, 1, 29],
    ["Alto · Newsletter", 6, 2, 6],
    ["Alto · Winter campaign", 4, 2, 4],
  ] as const) {
    const board = Object.values(boards).find((b) => b.name === name)!;
    const productFrames = Object.values(board.nodes).filter((n) => n.type === "frame");
    expect(productFrames, name).toHaveLength(count);
    expect(Object.keys(board.startingPoints)).toHaveLength(starts);
    expect(Object.keys(board.flows)).toHaveLength(links);
    for (const frame of productFrames)
      expect(sources[pages[frame.pageId]!.sourceDocId]).toBeTruthy();
  }
  expect(Object.values(pages).filter((p) => p.kind === "email")).toHaveLength(3);

  const booking = Object.values(boards).find((board) => board.name === "Alto · Booking app")!;
  const recorded = Object.values(booking.nodes).flatMap((node) =>
    node.type === "frame" && node.snapshotId ? [snapshots[node.snapshotId]!] : [],
  );
  expect(Object.fromEntries(recorded.map((s) => [s.name, s.actions.map((a) => a.t)]))).toEqual({
    "Cancellation modal open": ["click"],
    "Invalid confirmation email": ["type"],
    "Ready to confirm": ["type", "type", "check"],
  });
}
