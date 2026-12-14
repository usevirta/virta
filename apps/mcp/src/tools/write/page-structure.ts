import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  AssetId,
  projectDoc,
  DocId,
  Page,
  PageId,
  PageKind,
  type ProjectDocAccessor,
  type ProjectRole,
} from "@virta/schema";
import {
  applyStoredDoc,
  loadDocState,
  lockDocUpdates,
  docs,
  docCheckpoints,
  projectVersionSources,
  type Db,
} from "@virta/schema/db";
import { ConflictError, DomainError, ForbiddenError } from "@virta/schema/errors";
import {
  addPageMetaTag,
  createFrameFromPage,
  deletePage,
  duplicatePage,
  MAX_PAGE_META_LENGTH,
  MAX_PAGE_META_TAGS,
  movePageMetaTag,
  pageDeletionImpact,
  removePageAttachment,
  removePageMetaTag,
  renamePage,
  savePageDatasets,
  setPageAllowFrames,
  setPageDeterministic,
  setPageKind,
  setPageMetaTag,
  setPageTitle,
  validDatasetName,
} from "@virta/schema/ops";
import { and, eq, notExists } from "drizzle-orm";
import { Doc } from "yjs";
import { z } from "zod";
import { found, jsonResult, ProjectIdInput } from "../read/common";
import { ownsSource, copyPageSource } from "../read/sources";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, checkSize, invalid, writeHints } from "./common";
import { inSequence, PageFrame, whileLocked } from "./page";
import type { AgentSession } from "../../session/agent-session";

const target = { projectId: ProjectIdInput, pageId: PageId };
const name = z.string().trim().min(1).max(200).optional();
const field = z.string().max(MAX_PAGE_META_LENGTH);
const tag = z.strictObject({ id: z.string().min(1).optional(), name: field, content: field });
type Context = { project: ProjectDocAccessor; role: ProjectRole };

function pageOf(project: ProjectDocAccessor, id: PageId) {
  const page = found(project.pages.get(id), "Page");
  const parsed = Page.safeParse(page);
  if (!parsed.success) throw new ConflictError("Invalid page");
  return parsed.data;
}

export function replaceTags(ctx: Context, pageId: PageId, tags: z.infer<typeof tag>[]) {
  const old = pageOf(ctx.project, pageId).meta.tags;
  const remaining = new Set(old.map((t) => t.id));
  for (const { id } of tags)
    if (id !== undefined && !remaining.delete(id))
      throw invalid("Unknown or duplicate meta tag id");
  for (const id of remaining) if (id !== undefined) removePageMetaTag(ctx, pageId, id);
  const ids = tags.map(({ id, name, content }) => {
    if (!id) return found(addPageMetaTag(ctx, pageId, { name, content }), "Meta tag");
    setPageMetaTag(ctx, pageId, id, { name, content });
    return id;
  });
  let before: string | null = null;
  for (const id of ids.reverse()) {
    movePageMetaTag(ctx, pageId, id, before);
    before = id;
  }
}

export function removePage(ctx: Context, pageId: PageId, force: boolean) {
  const impact = pageDeletionImpact(ctx.project, pageId);
  const refs = [...impact.frames.map((frame) => frame.nodeId), ...impact.snapshots];
  if (refs.length && !force)
    throw new DomainError("orphaned_refs", "Deleting this page removes frames or snapshots", {
      refs,
      impact,
    });
  return { deleted: true, impact: found(deletePage(ctx, pageId), "Page") };
}

async function copySource(db: Db, agent: AgentSession, original: DocId) {
  const { state } = found(await copyPageSource(db, agent, original), "Page source");
  const id = DocId.parse(randomUUID());
  await db.transaction(async (tx) => {
    await tx
      .insert(docs)
      .values({ id, kind: "page", ownerId: agent.projectId, parentDocId: agent.rootDocId });
    await tx
      .insert(docCheckpoints)
      .values({ docId: id, state: Buffer.from(state), uptoUpdateId: 0n });
  });
  return id;
}

async function cleanupSource(db: Pick<Db, "select" | "delete">, agent: AgentSession, id: DocId) {
  // A version's checkpoint must remain readable after deletion.
  await db
    .delete(docs)
    .where(
      and(
        eq(docs.id, id),
        eq(docs.ownerId, agent.projectId),
        eq(docs.parentDocId, agent.rootDocId),
        eq(docs.kind, "page"),
        notExists(
          db
            .select({ id: projectVersionSources.docId })
            .from(projectVersionSources)
            .where(eq(projectVersionSources.docId, id)),
        ),
      ),
    );
}

// A page may be created and removed in the same buffered batch. Absence alone
// cannot distinguish that deletion from a checkpoint predating its creation.
function pendingCleanup(root: ProjectDocAccessor) {
  return root.doc.getMap<unknown>("pendingPageSourceCleanup");
}

function referencesSource(root: ProjectDocAccessor, id: DocId) {
  return root.pages.ids().some((key) => root.pages.at(key)?.get("sourceDocId") === id);
}

async function finishDeletion(db: Db, agent: AgentSession, pageId: PageId, id: DocId) {
  const live = await agent.project();
  for (const wait of [0, 100, 250, 500, 1000, 1500, 2000]) {
    if (wait) await delay(wait);
    const done = await db.transaction(async (tx) => {
      // Serialize the final check and source removal with persisted root updates.
      await lockDocUpdates(tx, agent.rootDocId);
      const stored = found(await loadDocState(tx, agent.rootDocId), "Project");
      const doc = new Doc();
      applyStoredDoc(doc, stored);
      const root = projectDoc(doc);
      if (pendingCleanup(root).get(pageId) !== id || root.pages.has(pageId)) return false;
      if (pendingCleanup(live).get(pageId) !== id || live.pages.has(pageId))
        throw new ConflictError("Page changed during deletion");
      if (!referencesSource(root, id) && !referencesSource(live, id))
        await cleanupSource(tx, agent, id);
      return true;
    });
    if (done) {
      await changeProject(db, agent, (project) => {
        const pending = pendingCleanup(project);
        if (pending.get(pageId) === id) pending.delete(pageId);
      });
      return;
    }
  }
  throw new ConflictError(
    "Page deletion is awaiting persistence. Retry page.delete to finish cleanup",
  );
}

export function registerPageStructure(registry: ToolRegistry, db: Db) {
  registry.register(
    defineTool({
      name: "page.updateMeta",
      title: "Edit page metadata",
      description:
        "Edit supplied properties. metaTags replaces the ordered list. Include existing tag ids to move or edit tags. A blank title clears it. Set allowFrames to true to let page code embed iframes from any HTTPS site and from blob: and data: URLs.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({
        ...target,
        name,
        kind: PageKind.optional(),
        title: field.optional(),
        metaTags: z.array(tag).max(MAX_PAGE_META_TAGS).optional(),
        deterministic: z.boolean().optional(),
        allowFrames: z.boolean().optional(),
      }),
      handler: async ({ projectId, pageId, ...input }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (project, role) => {
            const ctx = { project, role };
            pageOf(project, pageId);
            if (input.metaTags) replaceTags(ctx, pageId, input.metaTags);
            if (input.name) renamePage(ctx, pageId, input.name);
            if (input.kind) setPageKind(ctx, pageId, input.kind);
            if (input.title !== undefined) setPageTitle(ctx, pageId, input.title);
            if (input.deterministic !== undefined)
              setPageDeterministic(ctx, pageId, input.deterministic);
            if (input.allowFrames !== undefined) setPageAllowFrames(ctx, pageId, input.allowFrames);
            return pageOf(project, pageId);
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "page.setDatasets",
      title: "Set template datasets",
      description: "Replace the page's named datasets. Omitted names are removed.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({
        ...target,
        datasets: z.record(z.string().refine(validDatasetName), z.record(z.string(), z.unknown())),
      }),
      handler: async ({ projectId, pageId, datasets }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (project) => {
            checkSize(datasets);
            const remove = Object.keys(pageOf(project, pageId).datasets).filter(
              (key) => !Object.hasOwn(datasets, key),
            );
            if (!savePageDatasets(project, pageId, { set: datasets, remove }))
              throw invalid("Invalid datasets");
            return { datasets: pageOf(project, pageId).datasets };
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "page.detach",
      title: "Detach an asset",
      description: "Remove the attachment from this page and keep the asset.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({ ...target, assetId: AssetId }),
      handler: async ({ projectId, pageId, assetId }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (project, role) => {
            pageOf(project, pageId);
            removePageAttachment({ project, role }, pageId, assetId);
            return {};
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "page.duplicate",
      title: "Duplicate a page",
      description:
        "Copy live sources and page properties, optionally placing a frame at a board position.",
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({ ...target, name, frame: PageFrame.optional() }),
      handler: async ({ projectId, pageId, name, frame }, { session }) => {
        const agent = await session(projectId);
        return inSequence(agent, async () => {
          const live = await assertWrite(db, agent);
          const project = await agent.project();
          const source = pageOf(project, pageId);
          if (frame) found(project.boards.at(frame.boardId), "Board");
          let provisional: DocId | undefined;
          let linked = false;
          try {
            const copy = await duplicatePage(
              {
                projectId,
                project,
                role: live.projectRole,
                api: {
                  duplicate: async (_, id) => {
                    provisional = await copySource(db, agent, id);
                    return provisional;
                  },
                },
              },
              pageId,
              name ?? source.name + " copy",
              undefined,
              (commit) =>
                changeProject(db, agent, (project, role) => {
                  if (frame) found(project.boards.at(frame.boardId), "Board");
                  const page = commit({ project, role });
                  linked = true;
                  if (frame)
                    createFrameFromPage(project, frame.boardId, { pageId: page.id, at: frame });
                  return page;
                }),
            );
            return jsonResult({ pageId: copy.id });
          } catch (error) {
            // An acknowledgement timeout can follow successful publication.
            if (provisional && (!linked || error instanceof ForbiddenError))
              await cleanupSource(db, agent, provisional);
            throw error;
          }
        });
      },
    }),
  );
  registry.register(
    defineTool({
      name: "page.delete",
      title: "Delete a page",
      description:
        "Delete the page and its source under a temporary lock (requires lock scope). Set force=true to also remove frames and snapshots.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({ ...target, force: z.boolean().default(false) }),
      handler: async ({ projectId, pageId, force }, { session }) => {
        const agent = await session(projectId);
        return inSequence(agent, async () => {
          await assertWrite(db, agent);
          const root = await agent.project();
          const retry = !root.pages.has(pageId);
          const id = retry
            ? DocId.parse(found(pendingCleanup(root).get(pageId), "Page"))
            : pageOf(root, pageId).sourceDocId;
          if (!retry) found((await ownsSource(db, agent, "page", id)) ? id : null, "Page source");
          const result = await whileLocked(agent, id, async () => {
            const removed = retry
              ? { deleted: true, impact: pageDeletionImpact(root, pageId) }
              : await changeProject(db, agent, (project, role) => {
                  if (pageOf(project, pageId).sourceDocId !== id)
                    throw new ConflictError("Page source changed");
                  const result = removePage({ project, role }, pageId, force);
                  pendingCleanup(project).set(pageId, id);
                  return result;
                });
            await finishDeletion(db, agent, pageId, id);
            return removed;
          });
          if (agent.heldLocks().includes(id)) await agent.unlock(id);
          return jsonResult(result);
        });
      },
    }),
  );
}
