import { randomUUID } from "node:crypto";
import { addPage, BoardId, can, DocId, newId, PageId, PageKind, projectDoc } from "@virta/schema";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { docs, type Db } from "@virta/schema/db";
import { ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { createFrameFromPage, MAX_COORD } from "@virta/schema/ops";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { invalidSource, writeSource, versionHash } from "../../lib/page-write";
import { found, jsonResult, MAX_SOURCE_CHARS, ProjectIdInput } from "../read/common";
import { assertSourceSize, ownsSource } from "../read/sources";
import { defineTool, type ToolRegistry } from "../registry";
import type { AgentSession } from "../../session/agent-session";

export const PageFrame = z.strictObject({
  boardId: BoardId,
  x: z.number().min(-MAX_COORD).max(MAX_COORD),
  y: z.number().min(-MAX_COORD).max(MAX_COORD),
});
const target = { projectId: ProjectIdInput, pageId: PageId };
const text = z.string().max(MAX_SOURCE_CHARS);
const Sources = z.strictObject({
  html: text.optional(),
  css: text.optional(),
  js: text.optional(),
});
// Serialize temporary locks, explicit lock changes and source acknowledgements in one session.
const pending = new WeakMap<AgentSession, Promise<void>>();
export async function inSequence<T>(session: AgentSession, run: () => Promise<T>): Promise<T> {
  const operation = (pending.get(session) ?? Promise.resolve()).then(run);
  const tail = operation.then(
    () => undefined,
    () => undefined,
  );
  pending.set(session, tail);
  try {
    return await operation;
  } finally {
    if (pending.get(session) === tail) pending.delete(session);
  }
}

async function sourceId(db: Db, agent: AgentSession, pageId: PageId) {
  const page = found((await agent.project()).pages.get(pageId), "Page");
  if (!(await ownsSource(db, agent, "page", page.sourceDocId)))
    throw new NotFoundError("Page source not found");
  return page.sourceDocId;
}

export async function whileLocked<T>(
  agent: AgentSession,
  id: string,
  run: (assertLock: () => Promise<void>) => Promise<T>,
) {
  const held = agent.heldLocks().includes(id);
  const grant = await agent.lock(id);
  try {
    return await run(() => agent.assertLock(id, grant));
  } finally {
    if (!held) {
      try {
        await agent.unlock(id);
      } catch (error) {
        process.stderr.write(
          JSON.stringify({
            level: "warn",
            message: "Failed to release temporary page lock",
            agentSessionId: agent.id,
            objectId: id,
            reason: error instanceof Error ? error.message : String(error),
          }) + "\n",
        );
      }
    }
  }
}

export function registerPageTools(registry: ToolRegistry, { db }: { db: Db }) {
  for (const action of ["lock", "unlock"] as const) {
    registry.register(
      defineTool({
        name: `page.${action}`,
        title: action === "lock" ? "Lock a page" : "Unlock a page",
        description:
          action === "lock"
            ? "Hold the page source lock for this session. Active sessions renew it automatically."
            : "Release this session's page lock.",
        input: z.strictObject(target),
        permission: "lock",
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
        handler: async ({ projectId, pageId }, { session }) => {
          const agent = await session(projectId);
          return inSequence(agent, async () => {
            const id = await sourceId(db, agent, pageId);
            if (action === "unlock")
              return jsonResult({ pageId, released: await agent.unlock(id) });
            await agent.lock(id);
            return jsonResult({ pageId });
          });
        },
      }),
    );
  }
  registry.register(
    defineTool({
      name: "page.update",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      title: "Update page sources",
      description:
        "Replace supplied source fields or apply one unified diff per field. Patch requires the page resource's baseHash. Acquires a temporary page lock unless the session holds one.",
      permission: ["write", "lock"],
      input: z.strictObject({
        ...target,
        mode: z.enum(["replace", "patch"]),
        sources: Sources,
        baseHash: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
        force: z.boolean().default(false),
      }),
      handler: async ({ projectId, pageId, mode, sources, baseHash, force }, { session }) => {
        if (!Object.keys(sources).length || (mode === "patch" && !baseHash))
          throw invalidSource("Supply source fields and a baseHash for patch mode");
        const agent = await session(projectId);
        return inSequence(agent, async () => {
          const id = await sourceId(db, agent, pageId);
          await assertSourceSize(db, "page", id);
          return whileLocked(agent, id, async () => {
            const hash = await writeSource(db, agent, id, pageId, sources, mode, baseHash, force);
            return jsonResult({ pageId, baseHash: hash });
          });
        });
      },
    }),
  );
  registry.register(
    defineTool({
      name: "page.create",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      title: "Create a page",
      description:
        "Create a page with optional HTML, CSS, JS and a frame at a board position. Initial sources require the lock scope.",
      permission: "write",
      input: z.strictObject({
        projectId: ProjectIdInput,
        name: z.string().trim().min(1).max(200),
        kind: PageKind.default("screen"),
        sources: Sources.optional(),
        frame: PageFrame.optional(),
      }),
      handler: async ({ projectId, name, kind, sources, frame }, { session }) => {
        const agent = await session(projectId);
        const live = await findLiveAgentSession(db, agent.id);
        if (!live || !can(live.projectRole, "editProject") || !live.scopes.includes("write"))
          throw new ForbiddenError();
        const pageId = newId<"PageId">();
        const id = DocId.parse(randomUUID());
        const project = await agent.project();
        if (frame) found(project.boards.at(frame.boardId), "Board");
        const create = async () => {
          await db
            .insert(docs)
            .values({ id, kind: "page", ownerId: projectId, parentDocId: agent.rootDocId });
          try {
            const hash =
              sources && Object.keys(sources).length
                ? await writeSource(db, agent, id, pageId, sources, "replace", undefined, false)
                : versionHash({ html: "", css: "", js: "", managedCss: "" });
            let frameId: string | undefined;
            await agent.transact(agent.rootDocId, (doc) => {
              const root = projectDoc(doc);
              if (frame) found(root.boards.at(frame.boardId), "Board");
              addPage(
                root,
                {
                  id: pageId,
                  sourceDocId: id,
                  name,
                  kind,
                  meta: { tags: [] },
                  attachments: [],
                  datasets: {},
                  deterministic: true,
                },
                "agent",
              );
              if (frame)
                frameId = createFrameFromPage(root, frame.boardId, { pageId, at: frame }).id;
            });
            return jsonResult({ pageId, baseHash: hash, ...(frameId ? { frameId } : {}) });
          } catch (error) {
            // Deleting the unlinked document cascades to its updates and checkpoints.
            await db.delete(docs).where(eq(docs.id, id));
            throw error;
          }
        };
        return sources && Object.keys(sources).length ? whileLocked(agent, id, create) : create();
      },
    }),
  );
}
