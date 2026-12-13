import { BoardId } from "@virta/schema";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../app/api-context";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { numberThreads, type ThreadSummary } from "./CommentMode";
import { ThreadList } from "./CommentsPanel";

it("filters by participation, mentions, unread, status, board and page and opens lost threads", async () => {
  const node = frame("frame0000001");
  const project = projectWith([node]);
  function row(text: string, day: number, patch: Partial<ThreadSummary>): ThreadSummary {
    return {
      id: crypto.randomUUID(),
      createdAt: new Date(2026, 1, day).toISOString(),
      creatorName: "Ada",
      authorKind: "user",
      status: "open",
      count: 1,
      unread: false,
      anchor: { kind: "board", boardId: BOARD, x: 10, y: 15 },
      latest: {
        name: "Ada",
        at: new Date(2026, 1, day).toISOString(),
        names: null,
        body: { nodes: [{ type: "text", text }] },
      },
      ...patch,
    };
  }
  const mine = row("First", 1, {
    participated: true,
    anchor: { kind: "node", nodeId: node.id, boardId: BOARD, rx: 0, ry: 0 },
  });
  const lost = row("Second", 2, {
    mentioned: true,
    anchor: { kind: "board", boardId: BoardId.parse("board0000002"), x: 0, y: 0 },
  });
  const done = row("Closed", 4, { status: "resolved" });
  const threads = numberThreads([done, lost, row("Third", 3, { unread: true }), mine]);
  const jump = vi.fn();
  const { client } = fakeApi({
    ["GET /threads/" + lost.id]: jsonResponse({ people: [], comments: [] }),
  });
  const screen = await render(
    <ApiProvider client={client}>
      <ThreadList
        project={project}
        mode={{
          showResolved: false,
          setShowResolved: vi.fn(),
          context: { active: true, pickers: new Map(), tracked: new Set() },
          path: "/threads",
          threads,
          reload: vi.fn(),
          error: null,
        }}
        writable={false}
        events={null}
        self=""
        close={vi.fn()}
        jump={jump}
      />
    </ApiProvider>,
  );
  const titles = () => Array.from(document.querySelectorAll(".cm-excerpt"), (el) => el.textContent);
  expect(titles()).toEqual(["Third", "Second", "First"]);
  expect(Array.from(document.querySelectorAll(".cm-summary b"), (el) => el.textContent)).toEqual([
    "#3",
    "#2",
    "#1",
  ]);
  const count = document.querySelector(".cm-replies");
  expect(count && getComputedStyle(count).whiteSpace).toBe("nowrap");
  await page.getByText("Oldest").click();
  expect(titles()).toEqual(["First", "Second", "Third"]);
  for (const [kind, title] of [
    ["Unread", "Third"],
    ["Involving me", "First"],
    ["Mentions", "Second"],
    ["Resolved", "Closed"],
  ] as const) {
    await page.getByRole("button", { name: new RegExp("^" + kind + " 1") }).click();
    expect(titles()).toEqual([title]);
  }
  await page.getByText("Closed").click();
  expect(jump).toHaveBeenCalledWith({ ...done, number: 4 });
  await page.getByRole("button", { name: /^Open 3/ }).click();
  await page.getByRole("combobox", { name: "Board" }).selectOptions(BOARD);
  expect(titles()).toEqual(["First", "Third"]);
  await page.getByRole("combobox", { name: "Page" }).selectOptions(node.pageId);
  expect(titles()).toEqual(["First"]);
  await page.getByRole("combobox", { name: "Page" }).selectOptions("All pages");
  await page.getByRole("combobox", { name: "Board" }).selectOptions("Deleted board");
  await page.getByText("Second").click();
  await expect.element(page.getByText("Element no longer present")).toBeVisible();
  expect(jump).toHaveBeenCalledTimes(1);
  await screen.unmount();
});
