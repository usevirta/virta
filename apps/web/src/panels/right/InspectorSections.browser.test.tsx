import { DocId, NodeId } from "@virta/schema";
import { createStartingPoint } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { createTextStyle } from "@virta/tokens";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createPrototypeStore } from "../../canvas/prototype/prototype-store";
import { createSelectionStore } from "../../canvas/selection/selection-store";
import { CommentsContext } from "../../features/comments/CommentsPanel";
import { ToastProvider } from "../../ui";
import { BoardDetails, FrameActions } from "./InspectorSections";
import type { LeftPanelValue } from "../left/left-context";

const frameId = NodeId.parse("frame0000001");
function fixture() {
  const project = projectWith([frame(frameId)]);
  const create = () => Promise.resolve(DocId.parse(crypto.randomUUID()));
  const present = vi.fn();
  const panel: LeftPanelValue = {
    project,
    boardId: BOARD,
    boards: [],
    selection: createSelectionStore(),
    readOnly: false,
    onBoardChange: vi.fn(),
    recordFrame: vi.fn(),
    openExport: vi.fn(),
    prototype: createPrototypeStore(present),
    peerCount: 2,
    pageOps: {
      project,
      role: "editor",
      projectId: crypto.randomUUID(),
      api: { create, duplicate: create },
    },
  };
  panel.selection.set([frameId]);
  return { panel, present };
}

it("lists board details, presents a starting point and shares the resolved filter", async () => {
  const { panel, present } = fixture();
  panel.selection.set([]);
  createTextStyle(
    panel.project,
    {
      name: "Body",
      fontFamily: "serif",
      fontSize: 16,
      fontWeight: 400,
      lineHeight: 24,
      letterSpacing: 0,
    },
    "user",
  );
  const startId = createStartingPoint(panel.project, BOARD, { frameId, name: "Checkout" });
  const setShowResolved = vi.fn();
  await render(
    <CommentsContext
      value={{
        project: panel.project,
        writable: true,
        self: "",
        events: null,
        jump: vi.fn(),
        mode: {
          context: { active: false, pickers: new Map(), tracked: new Set() },
          path: "",
          error: null,
          reload: vi.fn(),
          threads: [
            {
              id: crypto.randomUUID(),
              anchor: { kind: "board", boardId: BOARD, x: 0, y: 0 },
              status: "open",
              creatorName: "Ada",
              authorKind: "user",
              count: 1,
              unread: false,
            },
          ],
          showResolved: false,
          setShowResolved,
        },
      }}
    >
      <BoardDetails panel={panel} boardId={BOARD} />
    </CommentsContext>,
  );
  const styles = page.getByRole("region", { name: "Text styles" });
  await expect.element(styles).toBeVisible();
  const text = (name: string) => page.getByRole("region", { name }).element().textContent;
  expect(text("Text styles")).toContain("Body");
  expect(text("Text styles")).toContain("16/24");
  expect(text("On this board")).toContain("2");
  expect(text("Comments")).toContain("1");
  await page.getByRole("switch", { name: "Show resolved" }).click({ force: true });
  expect(setShowResolved).toHaveBeenCalledWith(true);
  await page.getByRole("button", { name: "Present" }).click();
  expect(present).toHaveBeenCalledWith({ frameId, startId });
});

it("routes frame actions to the editor", async () => {
  const { panel, present } = fixture();
  await render(
    <ToastProvider>
      <FrameActions panel={panel} boardId={BOARD} frameId={frameId} />
    </ToastProvider>,
  );
  for (const name of ["Present", "Record state", "Export"])
    await page.getByRole("button", { name, exact: true }).click();
  expect(present).toHaveBeenCalledWith({ frameId });
  expect(panel.recordFrame).toHaveBeenCalledWith(frameId, "source");
  expect(panel.openExport).toHaveBeenCalledOnce();
});

it("disables mutations and export for a guest viewer", async () => {
  const { panel } = fixture();
  panel.pageOps.role = "guest-view";
  await render(
    <ToastProvider>
      <FrameActions panel={panel} boardId={BOARD} frameId={frameId} />
    </ToastProvider>,
  );
  for (const name of ["Record state", "As breakpoints", "Duplicate page", "Export"])
    await expect.element(page.getByRole("button", { name })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Inspect" })).toBeEnabled();
});
