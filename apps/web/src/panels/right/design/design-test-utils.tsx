import { addPage, BoardId, DocId, NodeId, PageId, projectDoc } from "@virta/schema";
import { addBreakpoint, createNode } from "@virta/schema/ops";
import { expect } from "vitest";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../../app/api-context";
import { createFrameModeStore, FrameModeContext } from "../../../canvas/frame/frame-mode";
import { createSelectionStore } from "../../../canvas/selection/selection-store";
import { createSubdocPool } from "../../../collab/subdoc-pool";
import { ProjectDocIdContext, SubdocPoolContext } from "../../../collab/usePageSource";
import { pageSourcesApi } from "../../../doc/page-sources-api";
import { createLockApi } from "../../../locks/lock-api";
import { createLockRequestApi } from "../../../locks/lock-requests-api";
import { createPageLocks } from "../../../locks/page-locks";
import { PageLocksContext } from "../../../locks/usePageLock";
import { fakeCollab, projectFixture } from "../../../test/fake-collab";
import { fakeApi, jsonResponse, type FakeResponse } from "../../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../../ui";
import { ProjectAssetsContext, type ProjectAssets } from "../../left/assets/assets-store";
import { LeftPanelContext } from "../../left/left-context";
import { DesignTab } from "./DesignTab";
import type { ReactNode } from "react";

/* The Design tab over a page shown in a Mobile (390px) frame, for the panel tests. */

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
export const LOCK_PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
export const SINCE = "2026-10-07T10:00:00.000Z";
export const GRANT = {
  actorId: ME,
  actorKind: "user",
  actorName: "Gabry",
  since: SINCE,
  token: "t",
};
const PAGE = PageId.parse("page00000001");
export const FRAME = NodeId.parse("frame0000001");
const PATH = LOCK_PATH;

export type DesignTabOptions = {
  kind?: "screen" | "email" | "fragment";
  /** Rendered next to the tab, inside the same providers (a drawer panel under test). */
  extra?: ReactNode;
  /** The project's assets, for the asset picker. */
  assets?: ProjectAssets;
  /** `docs.id` of the project root document, which component sources derive from. */
  projectDocId?: string | null;
  /** The signed-in user's role in the project. */
  role?: "editor" | "viewer";
};

export async function renderDesignTab(
  lockRoutes: Record<string, FakeResponse>,
  {
    kind = "screen",
    extra = null,
    assets = undefined,
    projectDocId = null,
    role = "editor",
  }: DesignTabOptions = {},
) {
  const { client, calls } = fakeApi({
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
    [`DELETE ${PATH}`]: jsonResponse({ released: true }),
    [`POST ${PATH}/heartbeat`]: jsonResponse(GRANT),
    ...lockRoutes,
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 50 });
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  const project = projectDoc(connection.doc);
  const boardId = BoardId.parse(project.boards.ids()[0]);
  const mobile = addBreakpoint(project, { name: "Mobile", width: 390 });
  addPage(
    project,
    {
      id: PAGE,
      name: "Cart",
      kind,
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
    w: 390,
    h: 600,
    rotation: 0,
    locked: false,
    pageId: PAGE,
    snapshotId: null,
    viewport: { breakpointId: mobile.id, width: 390, height: 600 },
    clip: true,
  });
  const selection = createSelectionStore();
  selection.set([FRAME]);
  const modes = createFrameModeStore();
  const screen = await render(
    <ThemeProvider defaultTheme="light">
      <ToastProvider>
        <ProjectAssetsContext value={assets ?? null}>
          <SubdocPoolContext value={pool}>
            <ProjectDocIdContext value={projectDocId}>
              <ApiProvider client={client}>
                <PageLocksContext
                  value={{ locks, project, role, requests: createLockRequestApi(client, PROJECT) }}
                >
                  <LeftPanelContext
                    value={{
                      project,
                      boards: [],
                      boardId,
                      onBoardChange: () => undefined,
                      selection,
                      readOnly: false,
                      pageOps: {
                        projectId: PROJECT,
                        role,
                        project,
                        api: pageSourcesApi(client),
                      },
                    }}
                  >
                    <FrameModeContext value={modes}>
                      <div style={{ width: 320 }}>
                        <DesignTab />
                      </div>
                      {extra}
                    </FrameModeContext>
                  </LeftPanelContext>
                </PageLocksContext>
              </ApiProvider>
            </ProjectDocIdContext>
          </SubdocPoolContext>
        </ProjectAssetsContext>
      </ToastProvider>
    </ThemeProvider>,
  );
  const source = () => {
    const doc = collab.subdoc(SOURCE);
    if (!doc) throw new Error("source not open");
    return doc;
  };
  /** Enters edit mode and waits for the page source to open. */
  const edit = async () => {
    modes.enter(FRAME, "edit");
    await expect.poll(() => collab.subdoc(SOURCE) !== undefined).toBe(true);
  };
  return { screen, locks, modes, source, edit, project, collab, calls };
}
