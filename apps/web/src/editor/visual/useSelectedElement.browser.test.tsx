import { addPage, BoardId, DocId, NodeId, PageId, projectDoc } from "@virta/schema";
import { createNode } from "@virta/schema/ops";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { createFrameModeStore, FrameModeContext } from "../../canvas/frame/frame-mode";
import { createSelectionStore } from "../../canvas/selection/selection-store";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { pageSourcesApi } from "../../doc/page-sources-api";
import { createLockApi } from "../../locks/lock-api";
import { createPageLocks } from "../../locks/page-locks";
import { PageLocksContext } from "../../locks/usePageLock";
import { LeftPanelContext } from "../../panels/left/left-context";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { useSelectedElement } from "./useSelectedElement";
import type { ProjectRole } from "@virta/schema";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
const GRANT = {
  actorId: ME,
  actorKind: "user",
  actorName: "Gabry",
  since: "2026-10-07T10:00:00.000Z",
  token: "t",
};
const PAGE = PageId.parse("page00000001");
const FRAME = NodeId.parse("frame0000001");

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

function Probe() {
  const selection = useSelectedElement();
  return (
    <p data-testid="probe">
      {selection.status === "element"
        ? `${selection.element.vid} ${selection.element.lock.status}`
        : selection.status}
    </p>
  );
}

async function setup(role: ProjectRole) {
  const { client, calls } = fakeApi({
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
    [`GET ${PATH}`]: jsonResponse({ holder: null }),
    [`POST ${PATH}`]: jsonResponse(GRANT),
    [`POST ${PATH}/heartbeat`]: jsonResponse(GRANT),
    [`DELETE ${PATH}`]: jsonResponse({ released: true }),
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 50 });
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  cleanup = () => locks.stop();
  const project = projectDoc(connection.doc);
  const boardId = BoardId.parse(project.boards.ids()[0]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Cart",
      kind: "screen",
      sourceDocId: DocId.parse(SOURCE),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      deterministic: false,
    },
    "user",
  );
  createNode(project, boardId, {
    id: FRAME,
    type: "frame",
    name: "Cart",
    x: 0,
    y: 0,
    w: 640,
    h: 400,
    rotation: 0,
    locked: false,
    pageId: PAGE,
    snapshotId: null,
    viewport: { width: 640, height: 400 },
    clip: true,
  });
  const selection = createSelectionStore();
  selection.set([FRAME]);
  const modes = createFrameModeStore();
  const screen = await render(
    <SubdocPoolContext value={pool}>
      <PageLocksContext value={{ locks, project, role }}>
        <LeftPanelContext
          value={{
            project,
            boards: [],
            boardId,
            onBoardChange: () => undefined,
            selection,
            readOnly: role === "viewer",
            pageOps: { projectId: PROJECT, role, project, api: pageSourcesApi(client) },
          }}
        >
          <FrameModeContext value={modes}>
            <Probe />
          </FrameModeContext>
        </LeftPanelContext>
      </PageLocksContext>
    </SubdocPoolContext>,
  );
  modes.enter(FRAME, "edit");
  modes.selectElement(FRAME, {
    vid: "tl2y8c4r",
    tag: "h1",
    rect: { x: 0, y: 0, width: 1, height: 1 },
  });
  const lockRequests = () => calls.filter((call) => call.method === "POST" && call.url === PATH);
  return { screen, lockRequests };
}

describe("useSelectedElement", () => {
  it("never asks a viewer's lock", async () => {
    const { screen, lockRequests } = await setup("viewer");
    await expect.element(screen.getByTestId("probe")).toHaveTextContent("tl2y8c4r idle");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(lockRequests()).toEqual([]);
  });

  it("acquires the lock for an editor", async () => {
    const { screen, lockRequests } = await setup("editor");
    await expect.element(screen.getByTestId("probe")).toHaveTextContent("tl2y8c4r held");
    expect(lockRequests()).toHaveLength(1);
  });
});
