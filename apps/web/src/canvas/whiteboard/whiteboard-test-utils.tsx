import { createPresencePublisher, type Node, type ProjectDocAccessor } from "@virta/schema";
import { BOARD, projectWith } from "@virta/schema/ops/test-utils";
import { MemoryRouter } from "react-router";
import { render } from "vitest-browser-react";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { createPeerStore, usePresencePeers } from "../../collab/presence";
import { RemoteSelections } from "../../collab/ui/RemoteSelections";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { ProjectAssetsContext, type ProjectAssets } from "../../panels/left/assets/assets-store";
import { LeftPanelContext, type LeftPanelValue } from "../../panels/left/left-context";
// Registers the Design tab of the inspector.
import "../../panels/right/design/DesignTab";
import { Shell } from "../../shell/Shell";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { actor, playPeer } from "../../test/fake-presence";
import { ThemeProvider, ToastProvider } from "../../ui";
import { createCameraStore, type CameraStore } from "../camera";
import { FrameDropLayer } from "../frame/FrameDropLayer";
import { NodeLayer } from "../NodeLayer";
import { createSelectionStore, type SelectionStore } from "../selection/selection-store";
import { SelectionLayer } from "../selection/SelectionLayer";
import { TextLockContext } from "../text-editing/cooperative-lock";
import { useActiveTool, useToolShortcuts } from "../tools/tool-hooks";
import { createToolStore, type ToolStore } from "../tools/tool-store";
import { Toolbar } from "../tools/Toolbar";
import { WHITEBOARD_TOOLS, WhiteboardToolLayer } from "../tools/WhiteboardToolLayer";
import { Viewport } from "../Viewport";
import {
  createTextEditStore,
  editNodeText,
  TextEditContext,
  type TextEditStore,
} from "./text-edit";
import { TextEditOverlay } from "./TextEditOverlay";
import type { SubdocPool } from "../../collab/subdoc-pool";
import type { PageOpsContext } from "@virta/schema/ops";

/** The signed-in user of the harness (a valid user id, so new stickies record it as author). */
export const ME = actor("6f1c2b9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f", "Gabriele Rossi");
export const MAYA = actor("0b6a3c1d-2e4f-4a5b-9c6d-7e8f9a0b1c2d", "Maya Lin");

const WORKSPACE = { name: "Acme", href: "/w/acme" };
const BOARDS = [{ id: BOARD, name: "Board 1" }];
const REGION = "Project editor";
const PROJECT = "Checkout";

type Parts = {
  project: ProjectDocAccessor;
  selection: SelectionStore;
  tools: ToolStore;
  edits: TextEditStore;
  awareness: Awareness;
  camera: CameraStore;
  readOnly: boolean;
};

export const TEST_PROJECT_ID = "6f1c1b7e-3c55-4a8e-9a43-1b2f0f6f1a10";
const pageOps = { projectId: TEST_PROJECT_ID, role: "editor" } as PageOpsContext;
function Editor({ project, selection, tools, edits, awareness, camera, readOnly }: Parts) {
  const tool = useActiveTool(tools);
  useToolShortcuts(tools);
  const peers = usePresencePeers(awareness);
  return (
    <Shell
      aria-label={REGION}
      workspace={WORKSPACE}
      projectName={PROJECT}
      boards={BOARDS}
      boardId={BOARD}
      tools={<Toolbar store={tools} camera={camera} />}
    >
      <Viewport
        camera={camera}
        handTool={tool === "hand"}
        overlay={
          <>
            <FrameDropLayer
              project={project}
              boardId={BOARD}
              selection={selection}
              pageOps={pageOps}
              readOnly={readOnly}
            />
            <SelectionLayer
              project={project}
              boardId={BOARD}
              store={selection}
              readOnly={readOnly}
              enabled={tool === "select"}
              boardActions={{ tools, canComment: !readOnly }}
              onEditText={(id) => editNodeText(project, BOARD, edits, id)}
            />
            <WhiteboardToolLayer
              readOnly={readOnly}
              project={project}
              boardId={BOARD}
              selection={selection}
              tools={tools}
              edits={edits}
              tool={WHITEBOARD_TOOLS.has(tool) && !readOnly ? tool : null}
            />
            {readOnly ? null : <TextEditOverlay project={project} boardId={BOARD} store={edits} />}
            <RemoteSelections project={project} boardId={BOARD} peers={peers} camera={camera} />
          </>
        }
      >
        <NodeLayer project={project} boardId={BOARD} />
      </Viewport>
    </Shell>
  );
}

/**
 * The board of an editor with whiteboard nodes: toolbar, selection, whiteboard tools, the in-place
 * text editor, remote "is editing" tags and the inspector's Design tab, signed in as ME.
 */
export async function renderWhiteboard(
  nodes: Node[] = [],
  options: {
    pool?: SubdocPool;
    assets?: ProjectAssets;
    mode?: "classic" | "focus";
    theme?: "light" | "dark";
    readOnly?: boolean;
    camera?: { x: number; y: number; zoom: number };
  } = {},
) {
  const project = projectWith(nodes);
  const selection = createSelectionStore();
  const tools = createToolStore();
  const edits = createTextEditStore();
  const camera = createCameraStore(options.camera ?? { x: 0, y: 0, zoom: 1 });
  const awareness = new Awareness(new Y.Doc());
  const publisher = createPresencePublisher(awareness, ME, { intervalMs: 0 });
  const peer = playPeer(awareness);
  const readOnly = options.readOnly ?? false;
  const left: LeftPanelValue = {
    project,
    boards: [{ id: BOARD, name: "Board 1", order: 0 }],
    boardId: BOARD,
    onBoardChange: () => undefined,
    selection,
    readOnly,
    pageOps,
  };
  const screen = await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider
          saved={{ mode: options.mode ?? "classic", theme: options.theme ?? "light" }}
        >
          <MemoryRouter>
            <TextLockContext value={{ peers: createPeerStore(awareness), publisher }}>
              <TextEditContext value={edits}>
                <SubdocPoolContext value={options.pool ?? null}>
                  <LeftPanelContext value={left}>
                    <ProjectAssetsContext value={options.assets ?? null}>
                      <Editor
                        project={project}
                        selection={selection}
                        tools={tools}
                        edits={edits}
                        awareness={awareness}
                        camera={camera}
                        readOnly={readOnly}
                      />
                    </ProjectAssetsContext>
                  </LeftPanelContext>
                </SubdocPoolContext>
              </TextEditContext>
            </TextLockContext>
          </MemoryRouter>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return { project, selection, tools, edits, camera, publisher, peer, screen };
}
