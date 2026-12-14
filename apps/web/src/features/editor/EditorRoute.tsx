import { UserId, can, type BoardId, type NodeId } from "@virta/schema";
import { ensureBoard, readBoards, type BoardSummary } from "@virta/schema/ops";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { createCameraStore } from "../../canvas/camera";
import { screenToBoard, type Point } from "../../canvas/coords";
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
import { hitTest } from "../../canvas/selection/hit-test";
import { createSelectionStore } from "../../canvas/selection/selection-store";
import { SelectionLayer } from "../../canvas/selection/SelectionLayer";
import { DockExtras } from "../../canvas/tools/DockExtras";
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
  actorKey,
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
import { Badge, Button, EmptyState, Icon, useSmallScreen, useToast } from "../../ui";
import { AuthContext } from "../auth/auth-context";
import { CommentFrames, useCommentMode, type ThreadSummary } from "../comments/CommentMode";
import { CommentPins, type CommentPinActions } from "../comments/CommentPins";
import { ThreadPopover } from "../comments/ThreadPopover";
import { EXPORT_PANEL } from "../export/ExportDialog";
import { GIT_PANEL } from "../git/GitConnection";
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
import { prototypePath } from "../prototype/prototype-link";
import { ShareNavigation } from "../share/share-navigation";
import { RecorderHost } from "../snapshots/recorder/RecorderPanel";
import { TOKENS_PANEL, TOKENS_SHORTCUT } from "../tokens/tokens-panel";
import { useServerOffset } from "../workshop/clock";
import { WorkshopLayer, WorkshopMenu } from "../workshop/Voting";
import { VOTING, TIMER } from "../workshop/workshop";
import { sameBoards } from "./boards";
import { EditorContexts } from "./EditorContexts";
import { useFileDropGuard } from "./file-drop-guard";
import { FocusedPageLock } from "./FocusedPageLock";
import { DEFAULT_CAMERA, readProjectView, rememberView } from "./project-view";
import { ReloadRequired } from "./ReloadRequired";
import { SyncChip } from "./SyncChip";
import type { ShellProps } from "../../shell/shell-context";
import type { Project } from "../projects/project-schemas";
import "./editor.css";

type Props = {
  project: Project;
  /** Leaves the project (back to its workspace). */
  onLeave: () => void;
  /** Workspace crumb, the app's main menu sections (workspace, project, account) and Share. */
  chrome?: Pick<ShellProps, "workspace" | "menu"> & {
    archive?: () => void;
    onShare?: (target: { boardId: string; frameId?: string } | null) => void;
  };
  /** How long the first sync may take before the editor offers a retry. */
  connectTimeoutMs?: number;
};

const NO_BOARDS: BoardSummary[] = [];

/** The first sync normally takes well under a second; this is a slow link or a down server. */
export const CONNECT_TIMEOUT_MS = 15_000;

/** Opens the project's collab document inside the editor shell. */
export function EditorRoute({
  project,
  onLeave,
  chrome,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
}: Props) {
  const t = useT("common");
  const compact = useSmallScreen();
  const navigate = useNavigate();
  const share = useContext(ShareNavigation);
  const api = useApi();
  const offset = useServerOffset(api);
  const [attempt, setAttempt] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
  const { pathname, search, hash } = useLocation();
  // The board query belongs to the editor's own path: never add it to a route opened from here.
  const [editor, setEditor] = useState({ projectId: project.id, path: pathname });
  if (editor.projectId !== project.id) setEditor({ projectId: project.id, path: pathname });
  const editorPath = editor.path;
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const linkedBoard = params.get("board");
  const rememberedId = useMemo(
    () => (share ? undefined : readProjectView(project.id)?.boardId),
    [project.id, share],
  );
  // A new link into the same editor supersedes a previous manual choice.
  const [previousLink, setPreviousLink] = useState(linkedBoard);
  const [activeBoardId, setActiveBoard] = useState<string | null>(null);
  if (previousLink !== linkedBoard) {
    setPreviousLink(linkedBoard);
    setActiveBoard(null);
  }
  const [camera] = useState(() => createCameraStore(DEFAULT_CAMERA));
  // Selection is local too; it belongs to the active board.
  const [selection] = useState(() => createSelectionStore());
  // Frame modes (board, interaction, edit) are local view state as well.
  const [frameModes] = useState(() => createFrameModeStore());
  // The active tool is local view state too.
  const [tools] = useState(() => createToolStore());
  const tool = useActiveTool(tools);
  // The whiteboard node whose text is edited in place is local too.
  const [edits] = useState(() => createTextEditStore());
  // Deletes that take flows or starting points along wait for the user's confirmation.
  const [deletes] = useState(() => createDeleteRequests());

  const toast = useToast();
  const formatShortcut = useShortcutFormat();
  useShortcut({
    id: "panels.tokens",
    combo: TOKENS_SHORTCUT,
    group: "panels",
    labelKey: "tokens.editor",
    when: () => !compact,
    run: () => {
      openPanel(TOKENS_PANEL);
    },
  });
  const auth = useContext(AuthContext);
  const user = auth?.state.status === "authenticated" ? auth.state.user : null;
  const selfId = user?.id ?? null;
  // Page locks of this project (10 · Multiplayer); held only while the editor is mounted.
  const locks = useMemo(
    () => createPageLocks({ api: createLockApi(api, project.id), selfId }),
    [api, project.id, selfId],
  );
  const doc = useProjectDoc(
    project.rootDocId,
    attempt,
    share ? undefined : (selfId ?? undefined),
    locks,
  );
  const readOnly = compact || doc.readOnly;
  const editable = can(project.role, "editProject") && !readOnly;
  const synced = doc.status === "synced";
  const history = useMemo(
    () => ({ projectId: project.id, editable, synced }),
    [project.id, editable, synced],
  );
  const canExport = can(project.role, "export");
  const openExport = useCallback(
    () =>
      openPanel(EXPORT_PANEL, {
        projectId: project.id,
        allowGit: can(project.role, "connectGitAndTokens"),
      }),
    [project.id, project.role],
  );
  useShortcut({
    id: EXPORT_PANEL,
    combo: "mod+shift+e",
    group: "panels",
    labelKey: "exports.title",
    when: () => !compact && canExport,
    run: openExport,
  });
  const openHistory = useCallback((save = false) => openPanel("versions.history", { save }), []);
  useShortcut({
    id: "versions.save",
    combo: "mod+shift+s",
    group: "panels",
    labelKey: "versions.save",
    when: () => editable,
    run: () => openHistory(true),
  });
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
  // Follow applies the peer's camera synchronously, before React switches boards.
  const followingBoard = useRef<string | null>(null);
  const followBoard = useCallback((id: BoardId) => {
    followingBoard.current = id;
    setActiveBoard(id);
  }, []);
  const follow = useFollow(doc.awareness, camera, presence, followBoard);
  useLayoutEffect(() => {
    if (!follow.following) followingBoard.current = null;
  }, [follow.following]);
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
    if (share) return;
    projectAssets.start();
    return () => {
      projectAssets.stop();
    };
  }, [projectAssets, share]);
  // The workspace's import origin allowlist: what the frames' CSP may grant external imports.
  const { resource: allowlistResource } = useApiResource(
    share ? null : importOriginsPath(project.workspaceId),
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
    if (share) return;
    locks.start();
    return () => {
      locks.stop();
    };
  }, [locks, share]);
  useEffect(
    () => (doc.awareness ? locks.connectAwareness(doc.awareness) : undefined),
    [doc.awareness, locks],
  );
  // In-app notifications of the signed-in user, live while the editor is open.
  const notifications = useMemo(
    () =>
      selfId === null || share
        ? null
        : createNotificationsStore({
            api,
            socketUrl: notificationsSocketUrl(api, window.location),
          }),
    [api, selfId, share],
  );
  useEffect(() => {
    notifications?.start();
    return () => {
      notifications?.stop();
    };
  }, [notifications]);
  const [recorderHost, setRecorderHost] = useState<HTMLDivElement | null>(null);
  const [promptHost, setPromptHost] = useState<HTMLDivElement | null>(null);
  const locksContext = useMemo(
    () =>
      doc.project
        ? {
            locks,
            project: doc.project,
            setPromptHost,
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
  const currentBoard =
    boards.find((board) => board.id === (activeBoardId ?? linkedBoard)) ??
    boards.find((board) => board.id === rememberedId) ??
    boards[0];
  const activeId = currentBoard?.id;
  const ready = doc.project !== null && doc.openable === true;
  const showBoard = ready && !doc.denied && doc.failure === null;
  useEffect(() => {
    if (share || !showBoard || !activeId || activeId === linkedBoard) return;
    if (pathname !== editorPath) return;
    const next = new URLSearchParams(params);
    next.set("board", activeId);
    void navigate({ search: next.toString(), hash }, { replace: true });
  }, [share, showBoard, activeId, linkedBoard, params, hash, navigate, pathname, editorPath]);
  const prototype = useMemo(
    () =>
      createPrototypeStore(
        activeId
          ? (target) => {
              const path = prototypePath(project.id, activeId, target);
              if (share) return share(path);
              if (compact) return void navigate(path);
              window.open(path, "_blank", "noopener,noreferrer");
            }
          : null,
      ),
    [activeId, project.id, share, compact, navigate],
  );
  const onTap = (point: Point) => {
    if (!doc.project || !activeId) return;
    const frames = readBoardNodes(doc.project, activeId)
      .filter(({ box }) => box.type === "frame")
      .map(({ id, box }) => ({ id, ...box }));
    const frameId = hitTest(frames, screenToBoard(point, camera.getSnapshot()));
    if (frameId) prototype.present?.({ frameId });
  };
  useEffect(() => {
    if (!activeId || !thumbnailScope) return;
    void api
      .send("POST", `/projects/${thumbnailScope.projectId}/boards/${activeId}/thumbnails`)
      .catch(() => undefined);
  }, [api, activeId, thumbnailScope]);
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
  // Viewport has published its bounds. Restore before either kind of reveal below.
  useLayoutEffect(() => {
    if (!showBoard || !activeId) return;
    const following = followingBoard.current === activeId;
    const saved = share ? undefined : readProjectView(project.id)?.cameras[activeId];
    if (!following) camera.setCamera(saved ?? DEFAULT_CAMERA);
    const stop = share
      ? undefined
      : rememberView(
          project.id,
          activeId,
          camera,
          () => followingBoard.current === null || followingBoard.current === activeId,
        );
    if (!following && !saved && compact) camera.zoomToFit();
    return stop;
  }, [showBoard, activeId, camera, compact, project.id, share]);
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
  useEffect(() => {
    const nodeId = params.get("frame");
    if (!showBoard || !nodeId || linkedBoard !== activeId) return;
    // Wait for Viewport to publish its bounds before centering the linked frame.
    const request = requestAnimationFrame(() => reveal({ boardId: activeId, nodeId }));
    return () => cancelAnimationFrame(request);
  }, [params, showBoard, linkedBoard, activeId, reveal]);
  useBoardUndo(doc.project, doc.readOnly, () => compact || pageUndoLive());
  useToolShortcuts(tools, !compact);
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

  const pins = useRef<CommentPinActions>(null);
  const canComment = !compact && can(project.role, "comment");
  const [jumpThread, setJumpThread] = useState<ThreadSummary | null>(null);
  const comments = useCommentMode(doc.project, project.id, doc.events, tool === "comment");
  const directoryPath = canComment ? comments.path + "/people" : undefined;

  // A synced project without boards (concurrent deletes of the last ones) gets a default board.
  const empty = showBoard && boards.length === 0;
  useEffect(() => {
    if (empty && !readOnly && doc.project) ensureBoard(doc.project);
  }, [empty, readOnly, doc.project]);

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
  const recordFrame = useCallback(
    (id: NodeId, kind: "source" | "duplicate" = "source", discard?: () => void) => {
      selection.set([id]);
      camera.zoomToSelection();
      frameModes.record(id, kind, discard);
    },
    [selection, camera, frameModes],
  );
  const boardPeers = peers.filter(
    (p) => p.boardId === activeId && (p.actor.kind !== "user" || p.actor.id !== selfId),
  );
  const peerCount = new Set(boardPeers.map((p) => actorKey(p.actor))).size;
  const archive = chrome?.archive;
  const leftPanel = useMemo(
    () =>
      doc.project && pageOps
        ? {
            project: doc.project,
            archive,
            workspaceId: project.workspaceId,
            boards,
            boardId: activeId ?? null,
            onBoardChange: setActiveBoard,
            selection,
            readOnly,
            pageOps,
            prototype,
            recordFrame,
            peerCount,
            openExport: canExport ? openExport : undefined,
            deletes,
            reveal,
          }
        : null,
    [
      doc.project,
      archive,
      project.workspaceId,
      boards,
      activeId,
      selection,
      readOnly,
      pageOps,
      prototype,
      recordFrame,
      peerCount,
      canExport,
      openExport,
      deletes,
      reveal,
    ],
  );
  const onFrameMenu = useFrameMenu({
    comment: canComment ? () => tools.set("comment") : undefined,
    openExport: canExport ? openExport : undefined,
    recordFrame,
    project: doc.project,
    boardId: activeId ?? null,
    selection,
    pageOps,
    readOnly,
    deletes,
    modes: frameModes,
    present: prototype.present ? (frameId) => prototype.present?.({ frameId }) : null,
  });
  // The main menu opens the project settings after the entries the app provides.
  const menu = useMemo(
    () => ({
      ...chrome?.menu,
      project: [
        {
          label: t("thread.title"),
          icon: "comment" as const,
          onSelect: () => openPanel("comments.panel"),
        },
        { label: t("workshop.voting"), icon: "vote" as const, onSelect: () => openPanel(VOTING) },
        { label: t("workshop.timer"), icon: "timer" as const, onSelect: () => openPanel(TIMER) },
        {
          label: t("git.title"),
          icon: "git" as const,
          onSelect: () =>
            openPanel(GIT_PANEL, {
              projectId: project.id,
              allowed: can(project.role, "connectGitAndTokens"),
            }),
        },
        ...(canExport
          ? [
              {
                label: t("exports.title"),
                icon: "download" as const,
                shortcut: formatShortcut("mod+shift+e"),
                onSelect: openExport,
              },
            ]
          : []),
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
    [chrome?.menu, t, formatShortcut, openHistory, canExport, openExport, project.id, project.role],
  );
  // Viewers cannot create nodes: the tool goes back to select.
  useEffect(() => {
    if (doc.readOnly && tool !== "select" && tool !== "hand" && tool !== "comment") tools.reset();
  }, [doc.readOnly, tool, tools]);

  const board = activeId && doc.project?.boards.at(activeId);
  const participants = new Map(
    boardPeers.filter((p) => p.actor.kind === "user").map((p) => [p.actor.id, p.actor.name]),
  );
  if (actor) participants.set(actor.id, actor.name);
  return (
    <EditorContexts
      workshop={
        board && activeId && doc.project
          ? {
              project: doc.project,
              board,
              boardId: activeId,
              offset,
              selection,
              camera,
              editor: editable ? (UserId.safeParse(selfId).data ?? null) : null,
              people: [...participants.values()],
            }
          : null
      }
      comments={
        doc.project
          ? {
              project: doc.project,
              mode: comments,
              writable: canComment,
              self: selfId ?? "",
              events: doc.events,
              jump(thread) {
                setActiveBoard(thread.anchor.boardId);
                setJumpThread(thread);
              },
            }
          : null
      }
      history={history}
      projectDocId={project.rootDocId}
      subdocs={doc.subdocs}
      textLocks={textLocks}
      edits={edits}
    >
      <NotificationsContext value={notifications}>
        <PageLocksContext value={compact ? null : locksContext}>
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
                      onPresent={
                        activeId
                          ? () =>
                              prototype.present?.({
                                frameId: [...selection.getSnapshot()][0] ?? "",
                              })
                          : undefined
                      }
                      workspace={chrome?.workspace ?? null}
                      menu={menu}
                      {...(chrome?.onShare
                        ? {
                            onShare: () => {
                              const frameId = [...selection.getSnapshot()][0];
                              chrome.onShare?.(
                                activeId
                                  ? { boardId: activeId, ...(frameId ? { frameId } : {}) }
                                  : null,
                              );
                            },
                          }
                        : {})}
                      projectName={project.name}
                      boards={ready ? boards : []}
                      boardId={currentBoard?.id ?? null}
                      onBoardChange={setActiveBoard}
                      tools={
                        showBoard && !compact ? (
                          <>
                            <Toolbar store={tools} camera={camera} />
                            {currentBoard && <DockExtras />}
                            {currentBoard && <WorkshopMenu />}
                          </>
                        ) : null
                      }
                      zoom={showBoard && !compact ? <ZoomPill camera={camera} /> : null}
                      notifications={notifications ? <NotificationsBell /> : null}
                      presence={
                        ready ? (
                          <AvatarBar
                            peers={peers}
                            self={actor}
                            follow={presence ? follow : undefined}
                            directoryPath={directoryPath}
                          />
                        ) : null
                      }
                      saveStatus={
                        <>
                          <SyncChip
                            status={doc.status}
                            storageFailed={doc.storageFailed}
                            branches={
                              showBoard && doc.drafts && doc.subdocs && pageOps
                                ? { drafts: doc.drafts, pool: doc.subdocs, locks, ops: pageOps }
                                : undefined
                            }
                          />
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
                      {doc.project && showBoard && !(empty && readOnly) ? (
                        <>
                          {currentBoard && !compact ? (
                            <EditShortcuts
                              project={doc.project}
                              boardId={currentBoard.id}
                              selection={selection}
                              readOnly={doc.readOnly}
                              active={tool === "select"}
                              deletes={deletes}
                            />
                          ) : null}
                          {!compact && <FrameDeleteDialog requests={deletes} />}
                          <Viewport
                            camera={camera}
                            browse={compact ? { onTap } : undefined}
                            handTool={!compact && tool === "hand"}
                            bounds={bounds}
                            overlay={
                              compact ? (
                                <SpotlightBanner follow={follow} />
                              ) : currentBoard ? (
                                <>
                                  <SelectionLayer
                                    project={doc.project}
                                    boardId={currentBoard.id}
                                    store={selection}
                                    readOnly={!editable}
                                    enabled={tool === "select"}
                                    boardActions={{
                                      tools,
                                      deletes,
                                      canComment,
                                      pins,
                                      spotlight: presence ? follow : undefined,
                                    }}
                                    onContextMenu={onFrameMenu}
                                    frameModes={frameModes}
                                    onEditText={(id) =>
                                      doc.project !== null &&
                                      editNodeText(doc.project, currentBoard.id, edits, id)
                                    }
                                  />
                                  <WhiteboardToolLayer
                                    readOnly={doc.readOnly}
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
                                  <div className="lk-banner-wrap" ref={setRecorderHost} />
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
                                    peers={boardPeers}
                                    publisher={presence}
                                    selection={presenceSelection}
                                  />
                                  <WorkshopLayer select={tool === "select"} />
                                  <CommentPins
                                    actions={pins}
                                    key={currentBoard.id}
                                    project={doc.project}
                                    boardId={currentBoard.id}
                                    store={prototype}
                                    jump={jumpThread}
                                    onJump={setJumpThread}
                                    mode={comments}
                                    writable={canComment}
                                    renderThread={(detail) => (
                                      <ThreadPopover
                                        {...detail}
                                        self={selfId ?? ""}
                                        writable={canComment}
                                        path={comments.path}
                                        refresh={comments.reload}
                                        events={doc.events}
                                      />
                                    )}
                                  />
                                  <SpotlightBanner follow={follow} />
                                  <LockRequestPrompts projectId={project.id} host={promptHost} />
                                </>
                              ) : null
                            }
                          >
                            {currentBoard ? (
                              <ThumbnailScopeContext value={share ? null : thumbnailScope}>
                                {/* Frames share element measurements between arrows and pins. */}
                                <PrototypeContext value={prototype}>
                                  <CommentFrames value={comments.context}>
                                    <RecorderHost value={recorderHost}>
                                      <NodeLayer
                                        project={doc.project}
                                        boardId={currentBoard.id}
                                        liveLimit={compact ? 4 : undefined}
                                      />
                                    </RecorderHost>
                                  </CommentFrames>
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
