import { usedComponentDefinitions } from "@virta/render";
import { CommentBody, ConflictError } from "@virta/schema";
import { comments, commentThreads, type Db } from "@virta/schema/db";
import { MAX_PNG_BYTES } from "@virta/schema/queues";
import { mergeTokenSets, readTokenSet } from "@virta/tokens";
import { and, asc, eq, isNull } from "drizzle-orm";
import { componentEngine } from "../render/component-engine";
import { captureFrame } from "../render/headless";
import { captureInput, prepareCapture } from "./frame-thumbnail";
import type { AgentResources } from "@virta/export";
import type { SigningKey } from "@virta/schema/signing";

type Thread = NonNullable<AgentResources["threads"]>[number];

async function openThreads(db: Db, projectId: string) {
  const rows = await db
    .select({
      id: commentThreads.id,
      anchor: commentThreads.anchor,
      body: comments.body,
    })
    .from(commentThreads)
    .innerJoin(comments, eq(comments.threadId, commentThreads.id))
    .where(
      and(
        eq(commentThreads.projectId, projectId),
        eq(commentThreads.status, "open"),
        isNull(comments.deletedAt),
      ),
    )
    .orderBy(
      asc(commentThreads.createdAt),
      asc(commentThreads.id),
      asc(comments.createdAt),
      asc(comments.id),
    );
  const threads = new Map<string, Thread>();
  for (const { id, anchor, body } of rows) {
    const thread: Thread = threads.get(id) ?? { status: "open", anchor, comments: [] };
    thread.comments.push(CommentBody.parse(body));
    threads.set(id, thread);
  }
  return [...threads.values()];
}

/** Bind to the authorized owner once. Page and component sources always come from the export cut. */
export async function agentResources(
  db: Db,
  origin: string,
  key: SigningKey,
  owner: { projectId: string; workspaceId: string },
  includeComments: boolean,
): Promise<AgentResources> {
  return {
    threads: includeComments ? await openThreads(db, owner.projectId) : undefined,
    async renderFrame({ signal, project, page, source, frame, components, libraryTokens }) {
      const definitions = usedComponentDefinitions(components, [source.html, source.js]);
      const tokens = mergeTokenSets(readTokenSet(project).tokens, libraryTokens ?? []);
      const prepared = await prepareCapture(
        db,
        origin,
        key,
        owner,
        project,
        // Exported screenshots keep nested frames blocked regardless of the editor setting.
        { ...page, allowFrames: false },
        frame,
        source,
        tokens,
        definitions.length
          ? {
              componentDocIds: [],
              componentDefinitions: definitions,
              componentEngine: await componentEngine(),
            }
          : { componentDocIds: [] },
      );
      const { png, error } = await captureFrame(
        captureInput(prepared.input, prepared.viewport, prepared.assets),
        signal,
      );
      if (error || png.length > MAX_PNG_BYTES)
        throw new ConflictError("Frame capture failed", { frameId: frame.id });
      return png;
    },
  };
}
