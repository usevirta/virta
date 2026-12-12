import { can } from "@virta/schema";
import { ensureBoard, readBoards, type BoardSummary } from "@virta/schema/ops";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { createCameraStore } from "../../canvas/camera";
import { AssetAliasEvents } from "../../canvas/frame/asset-alias-events";
import { createFrameModeStore } from "../../canvas/frame/frame-mode";
import { FrameDropLayer } from "../../canvas/frame/FrameDropLayer";
import { FrameModeBar } from "../../canvas/frame/FrameModeBar";
import { ThumbnailScopeContext } from "../../canvas/frame/thumbnail-cache";
import { useFrameMenu } from "../../canvas/frame/use-frame-menu";
import { AssetUrlStoreContext, useProjectAssetUrls } from "../../canvas/frame/useAssetResolver";
import { NodeLayer } from "../../canvas/NodeLayer";
import { contentBounds } from "../../canvas/nodes/node-box";
import { FlowArrows } from "../../canvas/prototype/FlowArrows";
import { createPrototypeStore, PrototypeContext } from "../../canvas/prototype/prototype-store";
import { boundsOfNodes, readBoardNodes } from "../../canvas/selection/board-nodes";
import { createSelectionStore } from "../../canvas/selection/selection-store";
import { SelectionLayer } from "../../canvas/selection/SelectionLayer";
import { EditShortcuts } from "../../canvas/tools/EditShortcuts";
import { FrameToolLayer } from "../../canvas/tools/FrameToolLayer";
import { useActiveTool, useToolShortcuts } from "../../canvas/tools/tool-hooks";
import { createToolStore } from "../../canvas/tools/tool-store";
import { Toolbar } from "../../canvas/tools/Toolbar";
import { WHITEBOARD_TOOLS, WhiteboardToolLayer } from "../../canvas/tools/WhiteboardToolLayer";
import { Viewport } from "../../canvas/Viewport";
import { createTextEditStore, editNodeText } from "../../canvas/whiteboard/text-edit";
import { TextEditOverlay } from "../../canvas/whiteboard/TextEditOverlay";
import { ZoomPill } from "../../canvas/ZoomControls";
import { useFollow } from "../../collab/follow";
import {
  createPeerStore,
  nodeSelectionSource,
  useLocalPresence,
  usePresencePeers,
  userActor,
} from "../../collab/presence";
import { AvatarBar } from "../../collab/ui/AvatarBar";
import { BoardPresence } from "../../collab/ui/BoardPresence";
import { SpotlightBanner } from "../../collab/ui/SpotlightBanner";
import { useProjectDoc } from "../../collab/useProjectDoc";
import { useYValue } from "../../collab/useYValue";
import { useDevHandle } from "../../dev/dev-handle";
// Defines the Code tab and the large code editor; Monaco itself loads only when one opens.
import "../../editor/code/CodePanel";
import { FrameDeleteDialog } from "../../doc/FrameDeleteDialog";
import { createDeleteRequests } from "../../doc/node-ops";
import { pageSourcesApi } from "../../doc/page-sources-api";
import { useBoardUndo } from "../../doc/use-board-undo";
import { FrameModeScope } from "../../editor/visual/FrameModeScope";
import { pageUndoLive } from "../../editor/visual/useVisualUndo";
import { useT } from "../../i18n/hooks";
import { createLockApi } from "../../locks/lock-api";
import { createLockRequestApi } from "../../locks/lock-requests-api";
import { createPageLocks } from "../../locks/page-locks";
import { LockRequestPrompts } from "../../locks/RequestControl";
import { PageLocksContext } from "../../locks/usePageLock";
import { createProjectAssets, ProjectAssetsContext } from "../../panels/left/assets/assets-store";
import { BoardsList } from "../../panels/left/BoardsList";
import { LeftPanelProvider } from "../../panels/left/LeftPanel";
// Defines the Design tab: node properties, and the visual editor in frame edit mode.
import "../../panels/right/design/DesignTab";
import "../../panels/right/inspect/InspectTab";
// Defines the Prototype tab; the board shows flow arrows while it is open.
import "../../panels/right/prototype/PrototypePanel";
// Defines the project settings dialog (breakpoints).
import "../../settings/ProjectSettings";
// Defines the external imports dialog (CSS sheets and ESM bundles).
import "../imports/ImportsPanel";
import { PROJECT_SETTINGS_PANEL } from "../../settings/settings-panel";
// Defines the variables editor drawer.
import "../tokens/TokensEditor";
import { openPanel } from "../../shell/panels/registry";
import { Shell } from "../../shell/Shell";
import { useShortcut, useShortcutFormat } from "../../shortcuts/useShortcut";
import { Badge, Button, EmptyState, Icon, useToast } from "../../ui";
import { AuthContext } from "../auth/auth-context";
import {
  ImportAllowlistContext,
  ImportOriginsResponse,
  importOriginsPath,
} from "../imports/import-allowlist";
// Defines the component editor page.
import "../components/editor/ComponentEditor";
// Defines the library page.
import "../libraries/LibraryPage";
import { LinkedLibrariesLoader } from "../libraries/LinkedLibrariesLoader";
import { NotificationsBell } from "../notifications/NotificationsBell";
// Defines the notifications drawer the bell opens.
import "../notifications/NotificationsPanel";
import {
  createNotificationsStore,
  NotificationsContext,
  notificationsSocketUrl,
} from "../notifications/useNotifications";
import { TOKENS_PANEL, TOKENS_SHORTCUT } from "../tokens/tokens-panel";
import "../versions/HistoryPanel";
import { VersionPreview, type PreviewTarget } from "../versions/VersionPreview";
import { sameBoards } from "./boards";
import { EditorContexts } from "./EditorContexts";
import { useFileDropGuard } from "./file-drop-guard";
import { FocusedPageLock } from "./FocusedPageLock";
import { ReloadRequired } from "./ReloadRequired";
import { SyncChip } from "./SyncChip";
import type { ShellProps } from "../../shell/shell-context";
import type { Project } from "../projects/project-schemas";
import type { BoardId, NodeId } from "@virta/schema";
import "./editor.css";

type Props = {
  project: Project;
  /** Leaves the project (back to its workspace). */
  onLeave: () => void;
  /** Workspace crumb, the app's main menu sections (workspace, project, account) and Share. */
  chrome?: Pick<ShellProps, "workspace" | "menu" | "onShare">;
  /** How long the first sync may take before the editor offers a retry. */
  connectTimeoutMs?: number;
};

const NO_BOARDS: BoardSummary[] = [];

/** The first sync normally takes well under a second; this is a slow link or a down server. */
export const CONNECT_TIMEOUT_MS = 15_000;

/** Opens the project's collab document inside the editor shell. */
export function EditorRoute(props: Props) {
  const [target, setTarget] = useState<PreviewTarget | null>(null);
  const preview = useCallback((id: string, name: string) => setTarget({ id, name }), []);
  const path = "/projects/" + props.project.id + "/versions";
  if (target)
    return (
      <VersionPreview
        target={target}
        project={props.project}
        path={path}
        exit={() => setTarget(null)}
      />
    );
  return <LiveEditor {...props} preview={preview} />;
}

function LiveEditor({
  preview,
  project,
  onLeave,
  chrome,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
}: Props & { preview: (id: string, name: string) => void }) {
  const t = useT("common");
  const api = useApi();
  const [attempt, setAttempt] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
  // The active board is local view state: the first board by order until another is chosen.
  const [activeBoardId, setActiveBoard] = useState<string | null>(null);
  // Local view state, never in the document. The origin sits clear of the Focus pills.
  const [camera] = useState(() => createCameraStore({ x: 96, y: 96, zoom: 1 }));
  // Selection is local too; it belongs to the active board.
  const [selection] = useState(() => createSelectionStore());
  // Frame modes (board, interaction, edit) are local view state as well.
  const [frameModes] = useState(() => createFrameModeStore());
  // The active tool is local view state too.
  const [tools] = useState(() => createToolStore());
  const tool = useActiveTool(tools);
  // The whiteboard node whose text is edited in place is local too.
  const [edits] = useState(() => createTextEditStore());
  // Prototype view state (arrows, selected flow, element rects) is local too.
  const [prototype] = useState(() => createPrototypeStore());
  // Deletes that take flows or starting points along wait for the user's confirmation.
  const [deletes] = useState(() => createDeleteRequests());
  const doc = useProjectDoc(project.rootDocId, attempt);
  const toast = useToast();
  const formatShortcut = useShortcutFormat();
  useShortcut({
    id: "panels.tokens",
    combo: TOKENS_SHORTCUT,
    group: "panels",
    labelKey: "tokens.editor",
    run: () => {
      openPanel(TOKENS_PANEL);
    },
  });
  // Opening the offline preview closes the live socket. Read the current status at the click,
  // including page editors still held by the subdocument pool's grace period.
  const currentDoc = useRef(doc);
  useEffect(() => {
    currentDoc.current = doc;
  }, [doc]);
  const previewWhenSaved = useCallback(
    (id: string, name: string) => {
      const live = currentDoc.current,
        pool = live.subdocs;
      const pending = pool?.openDocIds().some((sourceId) => {
        const handle = pool.acquire(sourceId);
        try {
          return handle.connection.getSnapshot().status !== "synced";
        } finally {
          handle.release();
        }
      });
      if (live.status !== "synced" || pending) {
        toast({ message: t("versions.waitForSync"), icon: "clock" });
        return;
      }
      preview(id, name);
    },
    [preview, toast, t],
  );
  const openHistory = useCallback(
    (save = false) =>
      openPanel("versions.history", {
        projectId: project.id,
        editable: can(project.role, "editProject") && !doc.readOnly,
        synced: doc.status === "synced",
        save,
        preview: previewWhenSaved,
      }),
    [project.id, project.role, doc.readOnly, doc.status, previewWhenSaved],
  );
  useShortcut({
    id: "versions.save",
    combo: "mod+shift+s",
    group: "panels",
    labelKey: "versions.save",
    when: () => can(project.role, "editProject") && !doc.readOnly,
    run: () => openHistory(true),
  });
  const auth = useContext(AuthContext);
  const user = auth?.state.status === "authenticated" ? auth.state.user : null;
  const selfId = user?.id ?? null;
  // Presence on the project document (10 · Multiplayer): who is here, where and what they selected.
  const actor = useMemo(() => (user ? userActor(user) : null), [user]);
  const presence = useLocalPresence(doc.awareness, actor);
  const peers = usePresencePeers(doc.awareness);
  const presenceSelection = useMemo(() => nodeSelectionSource(selection), [selection]);
  // Cooperative locks on node text: text editors read the peers and announce their own edits.
  const textLocks = useMemo(
    () => (doc.awareness ? { peers: createPeerStore(doc.awareness), publisher: presence } : null),
    [doc.awareness, presence],
  );
  // Follow an actor's view, or present this one (spotlight); following switches boards too.
  const follow = useFollow(doc.awareness, camera, presence, setActiveBoard);
  // Page locks of this project (10 · Multiplayer); held only while the editor is mounted.
  const locks = useMemo(
    () => createPageLocks({ api: createLockApi(api, project.id), selfId }),
    [api, project.id, selfId],
  );
  // Frame thumbnails belong to the signed-in user and this project (canvas/frame/thumbnail-cache).
  const thumbnailScope = useMemo(
    () =>
      selfId === null
        ? null
        : { userId: selfId, workspaceId: project.workspaceId, projectId: project.id },
    [selfId, project.workspaceId, project.id],
  );
  // Signed asset URLs for the frames, per user and project like the thumbnails.
  const assetUrls = useProjectAssetUrls(api, thumbnailScope);
  // The project's assets (Assets tab, drawer, picker), live while the editor is mounted.
  const projectAssets = useMemo(
    () =>
      createProjectAssets({
        client: api,
        projectId: project.id,
        canEdit: can(project.role, "editProject"),
      }),
    [api, project.id, project.role],
  );
  useEffect(() => {
    projectAssets.start();
    return () => {
      projectAssets.stop();
    };
  }, [projectAssets]);
  // The workspace's import origin allowlist: what the frames' CSP may grant external imports.
  const { resource: allowlistResource } = useApiResource(
    importOriginsPath(project.workspaceId),
    ImportOriginsResponse,
  );
  const allowlistRules =
    allowlistResource.status === "ready" ? allowlistResource.data.origins : null;
  const importAllowlist = useMemo(
    () => ({ workspaceId: project.workspaceId, rules: allowlistRules ?? [] }),
    [project.workspaceId, allowlistRules],
  );
  useFileDropGuard();
  const projectEvents = doc.events;
  useEffect(
    () =>
      projectEvents?.((event) => {
        projectAssets.handleEvent(event);
      }),
    [projectEvents, projectAssets],
  );
  useEffect(() => {
    locks.start();
    return () => {
      locks.stop();
    };
  }, [locks]);
  // In-app notifications of the signed-in user, live while the editor is open.
  const notifications = useMemo(
    () =>
      selfId === null
        ? null
        : createNotificationsStore({
            api,
            socketUrl: notificationsSocketUrl(api, window.location),
          }),
    [api, selfId],
  );
  useEffect(() => {
    notifications?.start();
    return () => {
      notifications?.stop();
    };
  }, [notifications]);
  const locksContext = useMemo(
    () =>
      doc.project
        ? {
            locks,
            project: doc.project,
            requests: createLockRequestApi(api, project.id),
            role: project.role,
          }
        : null,
    [locks, doc.project, api, project.id, project.role],
  );
  // Local page edits the server refused (the lock moved meanwhile) are dropped: say so.
  useEffect(
    () =>
      doc.subdocs?.onDiscard(() => {
        toast({ message: t("locks.discarded"), icon: "lock" });
      }),
    [doc.subdocs, toast, t],
  );
  const waiting = doc.openable === null && !doc.denied && doc.failure === null;
  const boards =
    useYValue(
      doc.project?.boards.y ?? null,
      () => (doc.project ? readBoards(doc.project) : []),
      sameBoards,
    ) ?? NO_BOARDS;
  const currentBoard = boards.find((board) => board.id === activeBoardId) ?? boards[0];
  const activeId = currentBoard?.id;
  const bounds = useMemo(
    () => ({
      content: () => {
        const nodes =
          activeId === undefined ? undefined : doc.project?.boards.at(activeId)?.record("nodes");
        return contentBounds(nodes?.ids().flatMap((id) => nodes.at(id)?.y ?? []) ?? []);
      },
      selection: () => {
        if (!doc.project || activeId === undefined) return null;
        return boundsOfNodes(readBoardNodes(doc.project, activeId), selection.getSnapshot());
      },
    }),
    [doc.project, activeId, selection],
  );
  // A node to show once its board is open (`reveal` from another board).
  const pendingReveal = useRef<string | null>(null);
  useEffect(() => {
    selection.clear();
    prototype.selectFlow(null);
    deletes.cancel();
    edits.close();
    const reveal = pendingReveal.current;
    pendingReveal.current = null;
    if (reveal !== null) {
      selection.set([reveal as NodeId]);
      camera.zoomToSelection();
    }
  }, [selection, prototype, deletes, edits, activeId, camera]);
  const reveal = useCallback(
    ({ boardId, nodeId }: { boardId: string; nodeId: string }) => {
      pendingReveal.current = null;
      // A board or node removed since the usages were read: nothing to show.
      const nodes = doc.project?.boards.at(boardId as BoardId)?.record("nodes");
      if (!nodes?.has(nodeId as NodeId)) return;
      if (boardId === activeId) {
        selection.set([nodeId as NodeId]);
        camera.zoomToSelection();
        return;
      }
      // Consumed by the effect above once the board is the active one.
      pendingReveal.current = nodeId;
      setActiveBoard(boardId);
    },
    [activeId, selection, camera, doc.project],
  );
  useBoardUndo(doc.project, doc.readOnly, pageUndoLive);
  useToolShortcuts(tools);
  useDevHandle(doc.project);

  // A project that never syncs (server down, blocked socket) must not spin forever.
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => {
      setTimedOut(true);
    }, connectTimeoutMs);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting, attempt, connectTimeoutMs]);

  const retry = () => {
    setTimedOut(false);
    setAttempt((n) => n + 1);
  };

  const ready = doc.project !== null && doc.openable === true;
  const showBoard = ready && !doc.denied && doc.failure === null;

  // A synced project without boards (concurrent deletes of the last ones) gets a default board.
  const empty = showBoard && boards.length === 0;
  useEffect(() => {
    if (empty && !doc.readOnly && doc.project) ensureBoard(doc.project);
  }, [empty, doc.readOnly, doc.project]);

  // Page sources open on demand through the pool (frames, code editor); never here.
  const pageOps = useMemo(
    () =>
      doc.project
        ? {
            projectId: project.id,
            role: project.role,
            project: doc.project,
            api: pageSourcesApi(api),
          }
        : null,
    [doc.project, project.id, project.role, api],
  );
  const leftPanel = useMemo(
    () =>
      doc.project && pageOps
        ? {
            project: doc.project,
            boards,
            boardId: activeId ?? null,
            onBoardChange: setActiveBoard,
            selection,
            readOnly: doc.readOnly,
            pageOps,
            prototype,
            deletes,
            reveal,
          }
        : null,
    [doc.project, boards, activeId, selection, doc.readOnly, pageOps, prototype, deletes, reveal],
  );
  const onFrameMenu = useFrameMenu({
    project: doc.project,
    boardId: activeId ?? null,
    selection,
    pageOps,
    readOnly: doc.readOnly,
    deletes,
  });
  // The main menu opens the project settings after the entries the app provides.
  const menu = useMemo(
    () => ({
      ...chrome?.menu,
      project: [
        { label: t("versions.history"), icon: "history" as const, onSelect: () => openHistory() },
        {
          label: t("tokensEditor.title"),
          icon: "token" as const,
          shortcut: formatShortcut(TOKENS_SHORTCUT),
          onSelect: () => {
            openPanel(TOKENS_PANEL);
          },
        },
        {
          label: t("shell.menu.projectSettings"),
          icon: "settings" as const,
          onSelect: () => {
            openPanel(PROJECT_SETTINGS_PANEL);
          },
        },
        ...(chrome?.menu?.project ?? []),
      ],
    }),
    [chrome?.menu, t, formatShortcut, openHistory],
  );
  // Viewers cannot create nodes: the tool goes back to select.
  useEffect(() => {
    if (doc.readOnly && tool !== "select" && tool !== "hand") tools.reset();
  }, [doc.readOnly, tool, tools]);

  return (
    <EditorContexts
      projectDocId={project.rootDocId}
      subdocs={doc.subdocs}
      textLocks={textLocks}
      edits={edits}
    >
      <NotificationsContext value={notifications}>
        <PageLocksContext value={locksContext}>
          <ProjectAssetsContext value={projectAssets}>
            <LeftPanelProvider value={leftPanel}>
              {/* Signed asset URLs reach the frames and the component previews of the panels. */}
              <AssetUrlStoreContext value={assetUrls}>
                <ImportAllowlistContext value={importAllowlist}>
                  <AssetAliasEvents source={doc.events} />
                  {doc.project ? (
                    <LinkedLibrariesLoader
                      events={doc.events}
                      projectId={project.id}
                      project={doc.project}
                    />
                  ) : null}
                  {/* Frame modes reach the canvas and the panels (code selection sync). */}
                  <FrameModeScope modes={frameModes}>
                    <Shell
                      aria-label={t("editor.region")}
                      workspace={chrome?.workspace ?? null}
                      menu={menu}
                      {...(chrome?.onShare ? { onShare: chrome.onShare } : {})}
                      projectName={project.name}
                      boards={ready ? boards : []}
                      boardId={currentBoard?.id ?? null}
                      onBoardChange={setActiveBoard}
                      tools={showBoard ? <Toolbar store={tools} /> : null}
                      zoom={showBoard ? <ZoomPill camera={camera} /> : null}
                      notifications={notifications ? <NotificationsBell /> : null}
                      presence={
                        ready ? <AvatarBar peers={peers} self={actor} follow={follow} /> : null
                      }
                      saveStatus={
                        <>
                          <SyncChip status={doc.status} />
                          {doc.readOnly ? (
                            <Badge>
                              <Icon name="lock" size="sm" />
                              {t("editor.readOnly")}
                            </Badge>
                          ) : null}
                        </>
                      }
                      boardsList={ready ? <BoardsList /> : null}
                    >
                      {doc.project && showBoard && !(empty && doc.readOnly) ? (
                        <>
                          {currentBoard ? (
                            <EditShortcuts
                              project={doc.project}
                              boardId={currentBoard.id}
                              selection={selection}
                              readOnly={doc.readOnly}
                              active={tool === "select"}
                              deletes={deletes}
                            />
                          ) : null}
                          <FrameDeleteDialog requests={deletes} />
                          <Viewport
                            camera={camera}
                            handTool={tool === "hand"}
                            bounds={bounds}
                            overlay={
                              currentBoard ? (
                                <>
                                  <SelectionLayer
                                    project={doc.project}
                                    boardId={currentBoard.id}
                                    store={selection}
                                    readOnly={doc.readOnly}
                                    enabled={tool === "select"}
                                    onContextMenu={onFrameMenu}
                                    frameModes={frameModes}
                                    onEditText={(id) =>
                                      doc.project !== null &&
                                      editNodeText(doc.project, currentBoard.id, edits, id)
                                    }
                                  />
                                  <WhiteboardToolLayer
                                    project={doc.project}
                                    boardId={currentBoard.id}
                                    selection={selection}
                                    tools={tools}
                                    edits={edits}
                                    tool={WHITEBOARD_TOOLS.has(tool) && !doc.readOnly ? tool : null}
                                  />
                                  {doc.readOnly ? null : (
                                    <TextEditOverlay
                                      project={doc.project}
                                      boardId={currentBoard.id}
                                      store={edits}
                                    />
                                  )}
                                  <FlowArrows
                                    readOnly={doc.readOnly}
                                    project={doc.project}
                                    boardId={currentBoard.id}
                                    selection={selection}
                                    store={prototype}
                                  />
                                  {pageOps ? (
                                    <>
                                      <FrameDropLayer
                                        project={doc.project}
                                        boardId={currentBoard.id}
                                        selection={selection}
                                        pageOps={pageOps}
                                        readOnly={doc.readOnly}
                                      />
                                      <FrameToolLayer
                                        project={doc.project}
                                        boardId={currentBoard.id}
                                        selection={selection}
                                        tools={tools}
                                        pageOps={pageOps}
                                        active={tool === "frame" && !doc.readOnly}
                                      />
                                    </>
                                  ) : null}
                                  <FocusedPageLock
                                    project={doc.project}
                                    boardId={currentBoard.id}
                                    selection={selection}
                                  />
                                  <FrameModeBar
                                    project={doc.project}
                                    boardId={currentBoard.id}
                                    selection={selection}
                                    modes={frameModes}
                                    enabled={tool === "select"}
                                  />
                                  <BoardPresence
                                    project={doc.project}
                                    boardId={currentBoard.id}
                                    camera={camera}
                                    peers={peers}
                                    publisher={presence}
                                    selection={presenceSelection}
                                  />
                                  <SpotlightBanner follow={follow} />
                                  <LockRequestPrompts projectId={project.id} />
                                </>
                              ) : null
                            }
                          >
                            {currentBoard ? (
                              <ThumbnailScopeContext value={thumbnailScope}>
                                {/* Frames report element rects for the prototype arrows. */}
                                <PrototypeContext value={prototype}>
                                  <NodeLayer project={doc.project} boardId={currentBoard.id} />
                                </PrototypeContext>
                              </ThumbnailScopeContext>
                            ) : null}
                          </Viewport>
                        </>
                      ) : (
                        <div className="ed">
                          {doc.denied ? (
                            <EmptyState icon="lock" title={t("editor.denied.title")} role="alert">
                              {t("editor.denied.body")}
                            </EmptyState>
                          ) : empty ? (
                            <EmptyState icon="board" title={t("editor.noBoards.title")}>
                              {t("editor.noBoards.body")}
                            </EmptyState>
                          ) : doc.failure === "unsupported" || doc.openable === false ? (
                            // The version check waits for the first sync: before it the document is empty, not old.
                            <ReloadRequired onLeave={onLeave} />
                          ) : doc.failure === "failed" ? (
                            <EmptyState
                              icon="error"
                              title={t("editor.failed.title")}
                              role="alert"
                              action={
                                <Button variant="primary" onClick={retry}>
                                  {t("editor.retry")}
                                </Button>
                              }
                            >
                              {t("editor.failed.body")}
                            </EmptyState>
                          ) : waiting && timedOut ? (
                            <EmptyState
                              icon="cloudOff"
                              title={t("editor.slow.title")}
                              action={
                                <Button variant="primary" onClick={retry}>
                                  {t("editor.retry")}
                                </Button>
                              }
                            >
                              {t("editor.slow.body")}
                            </EmptyState>
                          ) : (
                            <p role="status" className="v-muted ed__loading">
                              {t("editor.loading")}
                            </p>
                          )}
                        </div>
                      )}
                    </Shell>
                  </FrameModeScope>
                </ImportAllowlistContext>
              </AssetUrlStoreContext>
            </LeftPanelProvider>
          </ProjectAssetsContext>
        </PageLocksContext>
      </NotificationsContext>
    </EditorContexts>
  );
}
