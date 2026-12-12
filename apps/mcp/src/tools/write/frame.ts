import { randomUUID } from "node:crypto";
import { BoardId, DocId, NodeId, addPage, newId, pageSourceDoc } from "@virta/schema";
import { docs, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError } from "@virta/schema/errors";
import { addCopiedPageFrame, duplicateFrameAsBreakpoints, readFrameNode } from "@virta/schema/ops";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { found, jsonResult, ProjectIdInput } from "../read/common";
import { readSource } from "../read/sources";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, invalid, writeHints } from "./common";
import { inSequence, whileLocked } from "./page";

export function registerFrameWrites(registry: ToolRegistry, { db }: { db: Db }) {
  registry.register(
    defineTool({
      name: "frame.duplicateAs",
      title: "Duplicate a frame",
      description:
        "Add missing breakpoints or copy the page sources and place a frame of the new page beside the original.",
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({
        projectId: ProjectIdInput,
        boardId: BoardId,
        frameId: NodeId,
        as: z.enum(["breakpoint", "page"]),
        name: z.string().trim().min(1).max(200).optional(),
      }),
      handler: async ({ projectId, boardId, frameId, as, name }, { session }) => {
        const agent = await session(projectId);
        if (as === "breakpoint")
          return jsonResult(
            await changeProject(db, agent, (root) => {
              found(readFrameNode(root, boardId, frameId), "Frame");
              return {
                frameIds: duplicateFrameAsBreakpoints(root, boardId, frameId, "agent").map(
                  (frame) => frame.id,
                ),
              };
            }),
          );
        return inSequence(agent, async () => {
          await assertWrite(db, agent);
          const root = await agent.project();
          const original = found(readFrameNode(root, boardId, frameId), "Frame");
          const page = found(root.pages.get(original.pageId), "Page");
          const source = found(
            await readSource<"html" | "css" | "js" | "managedCss">(
              db,
              agent,
              "page",
              page.sourceDocId,
            ),
            "Page source",
          );
          if (source.truncated.length) throw invalid("Page source too large to duplicate");
          const id = DocId.parse(randomUUID());
          const pageId = newId<"PageId">();
          return whileLocked(agent, id, async () => {
            await db
              .insert(docs)
              .values({ id, kind: "page", ownerId: projectId, parentDocId: agent.rootDocId });
            let linkedLocally = false;
            try {
              await agent.transact(
                id,
                (doc) => {
                  const copy = pageSourceDoc(doc);
                  for (const field of copy.fields)
                    copy.replace(field, source.fields[field], "agent");
                },
                { objectId: id },
              );
              return jsonResult(
                await changeProject(db, agent, (project) => {
                  const frame = found(readFrameNode(project, boardId, frameId), "Frame");
                  const entry = found(project.pages.get(frame.pageId), "Page");
                  if (frame.pageId !== original.pageId || entry.sourceDocId !== page.sourceDocId)
                    throw new ConflictError("Frame page changed");
                  addPage(
                    project,
                    {
                      id: pageId,
                      sourceDocId: id,
                      name: name ?? page.name + " copy",
                      meta: entry.meta,
                      attachments: entry.attachments,
                      datasets: entry.datasets,
                      kind: entry.kind,
                      deterministic: entry.deterministic,
                    },
                    "agent",
                  );
                  const copied = addCopiedPageFrame(project, boardId, frame, pageId, "agent");
                  linkedLocally = true;
                  return { pageId, frameIds: [copied.id] };
                }),
              );
            } catch (error) {
              // A lost acknowledgement can follow a successful publication. Keep its source intact.
              if (!linkedLocally || error instanceof ForbiddenError)
                await db.delete(docs).where(eq(docs.id, id));
              throw error;
            }
          });
        });
      },
    }),
  );
}
