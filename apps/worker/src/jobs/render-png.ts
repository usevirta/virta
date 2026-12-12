import { Page, Snapshot, projectDoc, type FrameNode } from "@virta/schema";
import { docs, projects, type Db } from "@virta/schema/db";
import { PublishedLibraries } from "@virta/schema/library-content";
import { defaultFrameSize, readBreakpointSettings } from "@virta/schema/ops";
import {
  replayRepairsMessage,
  MAX_PNG_BYTES,
  type RenderJob,
  type RenderResult,
} from "@virta/schema/queues";
import { replayRepairs } from "@virta/snapshot/editing";
import { and, eq, isNull } from "drizzle-orm";
import { withFrame } from "../render/headless";
import { boardPng, RenderFailure } from "./board-png";
import { captureInput, pageSourceRow, prepareFrame, readDoc } from "./frame-thumbnail";
import { pageDom, presetFor } from "./page-dom";
import type { SigningKey } from "@virta/schema/signing";

export function checkedPng(png: Buffer) {
  if (png.length > MAX_PNG_BYTES) throw new RenderFailure("too_large");
  return png.toString("base64");
}

export async function renderProject(
  db: Db,
  origin: string,
  key: SigningKey,
  { projectId, request, expiresAt }: RenderJob,
): Promise<RenderResult> {
  /** Each browser session only gets what is left of the caller's budget. */
  const remaining = () => expiresAt - Date.now();
  function checkTime() {
    if (remaining() <= 0) throw new RenderFailure("timeout");
  }
  try {
    checkTime();
    const [owner] = await db
      .select({ projectId: projects.id, workspaceId: projects.workspaceId, rootDocId: docs.id })
      .from(projects)
      .innerJoin(docs, eq(docs.ownerId, projects.id))
      .where(
        and(eq(projects.id, projectId), eq(docs.kind, "project"), isNull(projects.archivedAt)),
      );
    if (!owner) return { failure: "not_found" };
    const root = await readDoc(db, owner.rootDocId);
    try {
      const project = projectDoc(root);
      const libraries = new PublishedLibraries(db);
      async function prepare(
        frame: Pick<FrameNode, "pageId" | "snapshotId" | "viewport" | "dataset" | "modes" | "h">,
        candidate?: Snapshot["actions"],
      ) {
        checkTime();
        const page = Page.safeParse(project.pages.get(frame.pageId));
        if (
          !owner ||
          !page.success ||
          !(await pageSourceRow(db, owner.rootDocId, projectId, page.data.sourceDocId))
        )
          throw new RenderFailure("not_found");
        if (frame.snapshotId && !candidate) {
          const snapshot = Snapshot.safeParse(project.snapshots.get(frame.snapshotId));
          if (!snapshot.success || snapshot.data.pageId !== frame.pageId)
            throw new RenderFailure("not_found");
        }
        const { input, viewport, assets } = await prepareFrame(
          db,
          origin,
          key,
          libraries,
          owner,
          owner.rootDocId,
          project,
          page.data,
          frame,
          candidate,
        );
        checkTime();
        // Recompose presets against the same source, libraries and signed resources.
        return (actions?: Snapshot["actions"]) =>
          captureInput(
            actions && input.snapshot
              ? { ...input, snapshot: { ...input.snapshot, actions } }
              : input,
            viewport,
            assets,
          );
      }
      const screenshot = async (frame: FrameNode) =>
        withFrame(
          (await prepare(frame))(),
          async (page, error) => {
            checkReplay(error);
            return checkedPng(await page.screenshot({ type: "png", timeout: 5000 }));
          },
          false,
          remaining(),
        );
      if (request.kind === "board.render") {
        const input = await boardPng(project, request, screenshot, db, owner, origin, key);
        checkTime();
        return await withFrame(
          input,
          async (page) => ({
            png: checkedPng(await page.screenshot({ type: "png", timeout: 5000 })),
          }),
          true,
          remaining(),
        );
      }
      if (request.kind === "snapshot.replay") {
        const { pageId, snapshotId, actions, preset } = request;
        const frame = {
          ...(request.frame ?? defaultFrameSize(readBreakpointSettings(project))),
          pageId,
          snapshotId,
        };
        const compose = await prepare(frame, actions);
        const base = compose();
        const inspect =
          (script: Snapshot["actions"]) =>
          (_page: unknown, error: string | null, state: ReplayState) =>
            Promise.resolve(inspectReplay(script, error, state));
        checkTime();
        if (!preset) return await withFrame(base, inspect(actions), false, remaining());
        const result = await withFrame(
          base,
          async (page, error, state) => {
            if (error !== null) return inspectReplay(actions, error, state);
            const presetAction = await presetFor(page, preset);
            return presetAction
              ? { presetAction }
              : { ...inspectReplay(actions, error, state), failedActionIndex: actions.length };
          },
          false,
          remaining(),
        );
        if (!("presetAction" in result)) return result;
        const script = [...actions, result.presetAction];
        const candidate = compose(script);
        checkTime();
        return {
          ...(await withFrame(candidate, inspect(script), false, remaining())),
          presetAction: result.presetAction,
        };
      }
      const compose = await prepare({
        ...request,
        snapshotId: request.snapshotId ?? null,
        h: request.viewport.height,
      });
      checkTime();
      return await withFrame(
        compose(),
        async (page, error) => {
          checkReplay(error);
          return request.kind === "page.dom"
            ? pageDom(page)
            : { png: checkedPng(await page.screenshot({ type: "png", timeout: 5000 })) };
        },
        false,
        remaining(),
      );
    } finally {
      root.destroy();
    }
  } catch (error) {
    if (error instanceof RenderFailure) return { failure: error.reason };
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" ||
        error.message.includes("timed out") ||
        Date.now() >= expiresAt)
    )
      return { failure: "timeout" };
    return { failure: "failed" };
  }
}

function checkReplay(error: string | null) {
  if (error !== null)
    throw new RenderFailure(error === "snapshot_timeout" ? "timeout" : "snapshot");
}

type ReplayState = { actionIndex?: string; repairs?: string };
export function inspectReplay(
  actions: Snapshot["actions"],
  error: string | null,
  state: ReplayState,
) {
  if (error !== null && state.actionIndex === undefined) checkReplay(error);
  if (!state.repairs) throw new RenderFailure("snapshot");
  const proposals = replayRepairsMessage.parse(JSON.parse(state.repairs));
  return {
    failedActionIndex: error === null ? null : Number(state.actionIndex),
    repairs: replayRepairs(actions, proposals),
  };
}
