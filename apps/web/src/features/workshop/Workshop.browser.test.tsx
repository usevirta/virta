import { endVoting, changeVote, startVoting, UserId, NodeId, type StickyNode } from "@virta/schema";
import { BOARD, projectWith } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createCameraStore } from "../../canvas/camera";
import { createSelectionStore } from "../../canvas/selection/selection-store";
import { StickyProperties } from "../../panels/right/WhiteboardProperties";
import { ToastProvider } from "../../ui";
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
function setup(): Workshop {
  const project = projectWith([note]),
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
  const button = page.getByRole("button", { name: "Vote for Item 1" });
  const remove = page.getByRole("button", { name: "Remove my vote from Item 1" });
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
