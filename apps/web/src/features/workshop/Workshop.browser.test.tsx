import {
  addPage,
  DocId,
  type Node,
  endVoting,
  changeVote,
  startVoting,
  UserId,
  NodeId,
  type StickyNode,
} from "@virta/schema";
import { BOARD, frame, projectWith, DESKTOP, MOBILE } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createCameraStore } from "../../canvas/camera";
import { createSelectionStore } from "../../canvas/selection/selection-store";
import { userActor } from "../../collab/presence";
import { StickyProperties } from "../../panels/right/WhiteboardProperties";
import { Modal, ToastProvider } from "../../ui";
import { Timer } from "./Timer";
import { Voting, WorkshopLayer } from "./Voting";
import { WorkshopContext, type Workshop } from "./workshop";

const note: StickyNode = {
  id: NodeId.parse("sticky000001"),
  type: "sticky",
  x: 45,
  y: 80,
  w: 220,
  h: 150,
  rotation: 0,
  locked: false,
  text: "North",
  color: "yellow",
};
function setup(nodes: Node[] = [note]): Workshop {
  const project = projectWith(nodes, [DESKTOP, MOBILE]),
    board = project.boards.at(BOARD);
  if (!board) throw new Error("Missing test board");
  return {
    project,
    board,
    boardId: BOARD,
    offset: 0,
    people: ["Amy", "Ben"],
    editor: UserId.parse(crypto.randomUUID()),
    camera: createCameraStore({ x: 0, y: 0, zoom: 1 }),
    selection: createSelectionStore(),
  };
}
it("spends and removes a dot by clicking on the board, keeping other ballots hidden", async () => {
  const scope = setup();
  startVoting(scope.board, [note.id], 1);
  changeVote(scope.board, UserId.parse(crypto.randomUUID()), note.id, 1);
  const screen = await render(
    <WorkshopContext value={scope}>
      <WorkshopLayer select />
    </WorkshopContext>,
  );
  const button = page.getByRole("button", { name: "Vote for North" });
  const remove = page.getByRole("button", { name: "Remove my vote from North" });
  await expect.element(remove).not.toBeInTheDocument();
  await button.click();
  await expect.element(button).toBeDisabled();
  await remove.click();
  await expect.element(button).toBeEnabled();
  await screen.unmount();
});
it("ranks the combined result only after the editor ends voting", async () => {
  const scope = setup();
  const screen = await render(<Voting scope={scope} close={vi.fn()} />);
  await page.getByRole("button", { name: "Start voting" }).click();
  changeVote(scope.board, UserId.parse(crypto.randomUUID()), note.id, 1);
  await page.getByRole("button", { name: "Vote for North" }).click();
  await expect.element(page.getByText("4 of 5 votes left")).toBeVisible();
  await page.getByRole("button", { name: "End and show results" }).click();
  await expect.element(page.getByText(/Votes · 2.*Participants · 2/)).toBeVisible();
  await screen.unmount();
});
it("keeps the voting summary and actions in view while scrolling through named frames", async () => {
  const desktop = frame("frame0000001", {
    viewport: { breakpointId: "desktop", width: 1440, height: "auto" },
  });
  const mobile = frame("frame0000002", {
    viewport: { breakpointId: "mobile", width: 390, height: "auto" },
  });
  const nodes = [
    desktop,
    mobile,
    ...Array.from({ length: 20 }, (_, i) =>
      frame("frame" + String(1000000 + i), { name: "Screen " + i }),
    ),
  ];
  const scope = setup(nodes);
  addPage(
    scope.project,
    {
      id: desktop.pageId,
      name: "Home",
      sourceDocId: DocId.parse(crypto.randomUUID()),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
    },
    "system",
  );
  const user = {
    id: crypto.randomUUID(),
    name: " Maya Lin ",
    email: "maya@example.test",
    avatarAssetId: null,
  };
  scope.people = [
    userActor(user).name,
    userActor({ ...user, name: "", email: "ben@example.test" }).name,
  ];
  startVoting(
    scope.board,
    nodes.map((n) => n.id),
    5,
  );
  const screen = await render(
    <Modal defaultOpen title="Dot voting">
      <Voting scope={scope} close={vi.fn()} />
    </Modal>,
  );
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Home · Desktop 1440")).toBeVisible();
  await expect.element(dialog.getByText("Home · Mobile 390")).toBeVisible();
  await expect.element(dialog.getByRole("img", { name: "Maya Lin" })).toHaveTextContent("ML");
  await expect.element(dialog.getByText("Maya Lin")).toBeVisible();
  await expect.element(dialog.getByText("ben", { exact: true })).toBeVisible();
  const list = dialog.getByRole("region", { name: "Items in this vote" });
  const summary = dialog.getByText("5 of 5 votes left").element();
  const end = dialog.getByRole("button", { name: "End and show results" }).element();
  await expect.element(dialog.getByRole("button", { name: "Close" })).toHaveFocus();
  await userEvent.tab();
  await expect.element(list).toHaveFocus();
  await Promise.all(
    dialog
      .element()
      .getAnimations()
      .map((animation) => animation.finished),
  );
  const rect = dialog.element().getBoundingClientRect();
  expect(rect.top).toBeGreaterThanOrEqual(0);
  expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
  expect(list.element().scrollHeight).toBeGreaterThan(list.element().clientHeight);
  const top = summary.getBoundingClientRect().top;
  await userEvent.keyboard("{End}");
  // End scrolls smoothly: wait until it reaches the bottom so it cannot undo the later reset.
  await expect
    .poll(() => {
      const el = list.element();
      return el.scrollHeight - el.clientHeight - el.scrollTop;
    })
    .toBeLessThanOrEqual(1);
  expect(summary.getBoundingClientRect().top).toBeCloseTo(top, 0);
  expect(end.getBoundingClientRect().bottom).toBeLessThanOrEqual(rect.bottom);
  await dialog.getByRole("button", { name: "End and show results" }).click();
  await expect.element(list).toHaveFocus();
  await expect.poll(() => list.element().scrollTop).toBe(0);
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await screen.unmount();
});

it("uses single-line content and falls back to item numbers only for unnamed objects", async () => {
  const nodes: Node[] = [
    { ...note, text: "  North  \n  star  " },
    {
      ...frame("shape0000001"),
      type: "shape",
      shape: "rect",
      text: "Review",
      fill: "#fff",
      stroke: "#000",
      strokeWidth: 1,
    },
    { ...frame("section00001"), type: "section", name: "Launch", role: "default", fill: "#fff" },
    { ...note, id: NodeId.parse("sticky000002"), text: "  " },
  ];
  const scope = setup(nodes);
  startVoting(
    scope.board,
    nodes.map((n) => n.id),
    5,
  );
  const screen = await render(<Voting scope={scope} close={vi.fn()} />);
  for (const name of ["North star", "Review", "Launch", "Item 4"]) {
    await expect.element(page.getByRole("button", { name: "Vote for " + name })).toBeEnabled();
  }
  await screen.unmount();
});

it("shares pause, resume and reset with a read-only participant", async () => {
  const scope = setup();
  const screen = await render(
    <>
      <Timer scope={scope} />
      <Timer scope={{ ...scope, editor: null }} chip />
    </>,
  );
  await page.getByRole("button", { name: "3 min", exact: true }).click();
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Pause" }).click();
  await expect.element(page.getByRole("button", { name: /^0[23]:\d{2} · Timer$/ })).toBeVisible();
  expect(scope.board.get("timer")?.endsAt).toBeNull();
  await page.getByRole("button", { name: "Resume" }).click();
  expect(scope.board.get("timer")?.endsAt).toBeTruthy();
  await page.getByRole("button", { name: "Reset" }).click();
  await expect.element(page.getByRole("timer")).not.toBeInTheDocument();
  await screen.unmount();
});

it("shows only my dots in the sticky inspector until voting ends", async () => {
  const scope = setup();
  startVoting(scope.board, [note.id], 2);
  changeVote(scope.board, UserId.parse(crypto.randomUUID()), note.id, 1);
  const screen = await render(
    <ToastProvider>
      <WorkshopContext value={scope}>
        <StickyProperties project={scope.project} boardId={BOARD} nodeId={note.id} />
      </WorkshopContext>
    </ToastProvider>,
  );
  await expect.element(page.getByRole("button", { name: "Start dot voting" })).toBeEnabled();
  await expect.element(page.getByText("0 votes")).toBeVisible();
  endVoting(scope.board);
  await expect.element(page.getByText("1 vote")).toBeVisible();
  await screen.unmount();
});
