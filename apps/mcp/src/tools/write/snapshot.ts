import {
  BoardId,
  newId,
  NodeId,
  PageId,
  projectDoc,
  SnapshotId,
  Vid,
  type ProjectDocAccessor,
  type Snapshot,
} from "@virta/schema";
import { ConflictError, DomainError } from "@virta/schema/errors";
import {
  createSnapshot,
  deleteSnapshot,
  duplicateStateFrame,
  framesShowingSnapshot,
  MAX_NAME_LENGTH,
  moveSnapshot,
  readFrameNode,
  readSnapshot,
  renameSnapshot,
  saveRecordedState,
  setFramesSnapshot,
  shownSnapshotId,
} from "@virta/schema/ops";
import {
  quickPreset,
  replayResult,
  RENDER_TIMEOUT_MS,
  type replayRequest,
} from "@virta/schema/queues";
import {
  applyReview,
  recordedTake,
  recordedActions,
  repairOptions,
  repairToWrite,
  saveQuickState,
  type BrokenEdit,
  type Decision,
} from "@virta/snapshot/editing";
import { Doc } from "yjs";
import { z } from "zod";
import { agentApi, type AgentApi } from "../../lib/agent-api";
import { found, jsonResult, ProjectIdInput } from "../read/common";
import { actionSummary } from "../read/snapshot";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, invalid, writeHints } from "./common";
import type { AgentSession } from "../../session/agent-session";
import type { Db } from "@virta/schema/db";

const target = { projectId: ProjectIdInput, snapshotId: SnapshotId };
const name = z.string().trim().min(1).max(MAX_NAME_LENGTH);
const index = z.int().nonnegative();
const fix = z.union([
  z.strictObject({
    actionIndex: index,
    proposedVid: Vid,
    proposalIndex: index.optional(),
    targetIndex: index.optional(),
  }),
  z.strictObject({ actionIndex: index, vid: Vid, targetIndex: index.optional() }),
  z.strictObject({ actionIndex: index, remove: z.literal(true) }),
]);

function source(root: ProjectDocAccessor, pageId: PageId, frameId?: NodeId) {
  found(root.pages.get(pageId), "Page");
  if (!frameId) return;
  for (const boardId of root.boards.ids()) {
    const frame = readFrameNode(root, boardId, frameId);
    if (!frame) continue;
    if (frame.pageId !== pageId) throw invalid("Frame belongs to a different page");
    const id = shownSnapshotId(root, frame.snapshotId, pageId);
    const { viewport, h, dataset, modes } = frame;
    return {
      boardId,
      frame: { viewport, h, dataset, modes },
      base: id ? readSnapshot(root, id) : null,
    };
  }
  throw invalid("Frame not found");
}

function repairContext(root: ProjectDocAccessor, snap: Snapshot, frameId?: NodeId) {
  const refs = framesShowingSnapshot(root, snap.id);
  if (!frameId && refs.length > 1) return null;
  const ref = frameId ? refs.find((r) => r.nodeId === frameId) : refs[0];
  if (!ref) return frameId ? null : { frame: undefined };
  const frame = readFrameNode(root, ref.boardId, ref.nodeId);
  if (!frame || frame.pageId !== snap.pageId || frame.snapshotId !== snap.id) return null;
  const { viewport, h, dataset, modes } = frame;
  return { boardId: ref.boardId, frameId: ref.nodeId, frame: { viewport, h, dataset, modes } };
}

function reconcile(
  root: ProjectDocAccessor,
  id: SnapshotId,
  actions: Snapshot["actions"],
  result: z.infer<typeof replayResult>,
) {
  const stored = found(readSnapshot(root, id), "Snapshot");
  const patch = repairToWrite(
    { snapshot: { seed: id, actions }, repairs: result.repairs },
    id,
    stored,
  );
  if (patch) root.snapshots.at(id)?.update(patch, "system");
}

function requireSuccess(result: z.infer<typeof replayResult>) {
  if (result.failedActionIndex !== null)
    throw new ConflictError("Snapshot replay failed", { actionIndex: result.failedActionIndex });
}

function review(snapshot: Snapshot, fixes: z.infer<typeof fix>[]) {
  const accepted: Decision[] = [];
  let edit: BrokenEdit | undefined;
  const endpoints = new Set<string>();
  for (const f of fixes) {
    const action = snapshot.actions[f.actionIndex];
    if (!action) throw invalid("Missing action");
    if ("remove" in f) {
      if (edit) throw invalid("Only one broken step can be edited per review");
      edit = { actionIndex: f.actionIndex };
      continue;
    }
    const targets = repairOptions(action, "proposedVid" in f ? f.proposedVid : undefined);
    const targetIndex = f.targetIndex ?? (targets.length === 1 ? targets[0]?.index : undefined);
    if (targetIndex === undefined || !targets.some((t) => t.index === targetIndex))
      throw invalid("Select a target endpoint");
    const key = `${f.actionIndex}:${targetIndex}`;
    if (endpoints.has(key)) throw invalid("Duplicate target");
    endpoints.add(key);
    if ("proposedVid" in f) accepted.push({ ...f, targetIndex });
    else {
      if (edit) throw invalid("Only one broken step can be edited per review");
      edit = { actionIndex: f.actionIndex, replacement: { targetIndex, vid: f.vid } };
    }
  }
  // Stage only this snapshot. No live Yjs changes until the entire review replays.
  const doc = new Doc();
  try {
    const scratch = projectDoc(doc);
    scratch.snapshots.set(snapshot.id, snapshot, "system");
    applyReview(scratch, snapshot, accepted, edit);
    const candidate = found(readSnapshot(scratch, snapshot.id), "Snapshot");
    if (
      candidate.repair?.length ||
      accepted.some(
        (d) =>
          !snapshot.repair?.some(
            (p, i) =>
              (d.proposalIndex === undefined || d.proposalIndex === i) &&
              d.actionIndex === p.actionIndex &&
              d.proposedVid === p.proposedVid,
          ),
      )
    )
      throw invalid("Review all current proposals");
    return { accepted, edit, actions: candidate.actions };
  } finally {
    doc.destroy();
  }
}

export function registerSnapshotWrites(registry: ToolRegistry, deps: AgentApi & { db: Db }) {
  const { db } = deps;
  const api = agentApi(deps, "agent-actions");
  async function replay(
    agent: AgentSession,
    signal: AbortSignal,
    input: Omit<z.infer<typeof replayRequest>, "kind">,
  ) {
    const timeout = AbortSignal.timeout(RENDER_TIMEOUT_MS + 2000);
    try {
      return await api.post(
        agent,
        AbortSignal.any([signal, timeout]),
        "snapshot.replay",
        { kind: "snapshot.replay", ...input },
        replayResult,
      );
    } catch (error) {
      if (timeout.aborted)
        throw new ConflictError("Render timed out", { reason: "render_timeout" });
      throw error;
    }
  }
  registry.register(
    defineTool({
      name: "snapshot.create",
      title: "Record a snapshot",
      permission: "write",
      annotations: writeHints(false),
      description:
        "Replay and save actions or one quick preset. With frameId, actions extend the displayed state in a sibling frame. A preset applies in place, appending to an existing state if shown.",
      input: z
        .strictObject({
          projectId: ProjectIdInput,
          pageId: PageId,
          name,
          frameId: NodeId.optional(),
          actions: recordedTake.optional(),
          preset: quickPreset.optional(),
        })
        .refine((v) => !!v.actions !== !!v.preset, "Supply actions or preset"),
      handler: async (
        { projectId, pageId, name, actions, preset, frameId },
        { session, signal },
      ) => {
        const agent = await session(projectId);
        await assertWrite(db, agent);
        const initial = source(await agent.project(), pageId, frameId);
        const snapshotId = (preset && initial?.base?.id) || newId<"SnapshotId">();
        const script = recordedActions(initial?.base?.actions ?? [], actions);
        const result = await replay(agent, signal, {
          pageId,
          snapshotId,
          actions: script,
          preset,
          frame: initial?.frame,
        });
        requireSuccess(result);
        if (preset && !result.presetAction) throw new ConflictError("Missing preset action");
        if (result.presetAction) script.push(result.presetAction);
        return jsonResult(
          await changeProject(db, agent, (root) => {
            if (JSON.stringify(source(root, pageId, frameId)) !== JSON.stringify(initial))
              throw new ConflictError("Frame changed during replay");
            if (!initial || !frameId) {
              found(
                createSnapshot(root, { id: snapshotId, pageId, name, actions: script }),
                "Snapshot",
              );
              reconcile(root, snapshotId, script, result);
              return { snapshotId };
            }
            if (result.presetAction) {
              saveQuickState(
                root,
                initial.boardId,
                frameId,
                pageId,
                initial.base?.id ?? null,
                name,
                result.presetAction,
                snapshotId,
              );
              reconcile(root, snapshotId, script, result);
              return { snapshotId, frameId };
            }
            const sibling = found(
              saveRecordedState(
                root,
                initial.boardId,
                frameId,
                pageId,
                name,
                script,
                false,
                snapshotId,
              ),
              "Frame",
            );
            reconcile(root, snapshotId, script, result);
            return { snapshotId, frameId: sibling };
          }),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "snapshot.update",
      title: "Update a snapshot",
      permission: "write",
      annotations: writeHints(true),
      description:
        "Rename, move to a zero-based position, or delete. For referenced states confirm frames=default to reset frames or frames=delete to remove them.",
      input: z
        .strictObject({
          ...target,
          name: name.optional(),
          position: index.optional(),
          delete: z.literal(true).optional(),
          frames: z.enum(["default", "delete"]).optional(),
        })
        .refine((v) =>
          v.delete
            ? !v.name && v.position === undefined
            : !v.frames && (!!v.name || v.position !== undefined),
        ),
      handler: async (
        { projectId, snapshotId, name, position, delete: remove, frames },
        { session },
      ) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            found(readSnapshot(root, snapshotId), "Snapshot");
            if (remove) {
              const affected = framesShowingSnapshot(root, snapshotId);
              if (affected.length && !frames)
                throw new DomainError(
                  "orphaned_refs",
                  "Choose what to do with frames showing this snapshot",
                  { frames: affected, refs: affected.map((f) => f.nodeId) },
                );
              deleteSnapshot(root, snapshotId, frames ?? "default");
            } else {
              if (name) renameSnapshot(root, snapshotId, name);
              if (position !== undefined) moveSnapshot(root, snapshotId, position);
            }
            return {};
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "snapshot.show",
      title: "Show a snapshot",
      permission: "write",
      annotations: writeHints(false),
      description:
        "Show a state in frames of one page, or null for default. Duplicate first to leave originals unchanged.",
      input: z.strictObject({
        projectId: ProjectIdInput,
        boardId: BoardId,
        frameIds: z.array(NodeId).min(1),
        snapshotId: SnapshotId.nullable(),
        duplicate: z.boolean().optional(),
      }),
      handler: async ({ projectId, boardId, frameIds, snapshotId, duplicate }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            const ids = [...new Set(frameIds)];
            const pages = new Set(
              ids.map((id) => found(readFrameNode(root, boardId, id), "Frame").pageId),
            );
            if (
              pages.size !== 1 ||
              (snapshotId && !pages.has(found(readSnapshot(root, snapshotId), "Snapshot").pageId))
            )
              throw invalid("Frames and snapshot must share a page");
            const result = duplicate
              ? ids.map((id) => found(duplicateStateFrame(root, boardId, id), "Frame").id)
              : ids;
            setFramesSnapshot(root, boardId, result, snapshotId);
            return { frameIds: result };
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "snapshot.repair",
      title: "Repair a snapshot",
      permission: "write",
      annotations: writeHints(true),
      description:
        "Accept pending proposals by proposedVid and replace (vid) or remove the broken step. Supply frameId when multiple frames show this snapshot. Indices start at zero. Replay before saving. Returns redacted action summaries.",
      input: z.strictObject({ ...target, frameId: NodeId.optional(), fixes: z.array(fix).min(1) }),
      handler: async ({ projectId, snapshotId, frameId, fixes }, { session, signal }) => {
        const agent = await session(projectId);
        await assertWrite(db, agent);
        const root = await agent.project();
        const snap = found(readSnapshot(root, snapshotId), "Snapshot");
        const { accepted, edit, actions } = review(snap, fixes);
        const context = repairContext(root, snap, frameId);
        if (!context) throw invalid("Select a frame showing this snapshot");
        const input = { pageId: snap.pageId, snapshotId, frame: context.frame };
        if (edit) {
          const before = await replay(agent, signal, { ...input, actions: snap.actions });
          if (before.failedActionIndex !== edit.actionIndex) {
            requireSuccess(before);
            throw invalid("Action is not broken");
          }
        }
        const result = await replay(agent, signal, { ...input, actions });
        requireSuccess(result);
        const response = jsonResult({ snapshotId, actions: actions.map(actionSummary) });
        await changeProject(db, agent, (current) => {
          if (JSON.stringify(repairContext(current, snap, frameId)) !== JSON.stringify(context))
            throw new ConflictError("Frame changed during replay");
          if (!applyReview(current, snap, accepted, edit))
            throw new ConflictError("Snapshot changed during replay");
          reconcile(current, snapshotId, actions, result);
        });
        return response;
      },
    }),
  );
}
