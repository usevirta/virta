import { randomUUID } from "node:crypto";
import { DocId, pageSourceDoc, projectDoc, type PageSource } from "@virta/schema";
import { docs, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import {
  assertNoProposalOrphans,
  prepareProposal,
  planProposalSources,
  publishProposal,
  type ProposalInput,
} from "@virta/schema/ops";
import { inArray } from "drizzle-orm";
import { assertSourceSize, ownsSource } from "../tools/read/sources";
import { assertWrite } from "../tools/write/common";
import { inSequence, whileLocked } from "../tools/write/page";
import { versionHash } from "./page-write";
import type { AgentSession } from "../session/agent-session";

async function withLocks<T>(agent: AgentSession, ids: DocId[], run: () => Promise<T>): Promise<T> {
  const id = ids.pop();
  return id ? whileLocked(agent, id, () => withLocks(agent, ids, run)) : run();
}

async function replace(agent: AgentSession, id: DocId, before: PageSource, next: PageSource) {
  await agent.transact(
    id,
    (doc) => {
      const source = pageSourceDoc(doc);
      if (versionHash(source.toJSON()) !== versionHash(before))
        throw new ConflictError("Page source changed");
      for (const field of source.fields)
        if (before[field] !== next[field]) source.replace(field, next[field], "agent");
    },
    { objectId: id },
  );
}

export function createWireframeProposal(db: Db, agent: AgentSession, input: ProposalInput) {
  return inSequence(agent, async () => {
    const live = await assertWrite(db, agent);
    if (!live.scopes.includes("wireframe")) throw new ForbiddenError();
    const ready = prepareProposal(await agent.project(), input);
    if (ready.status === "confirmation-required") return ready;
    const ids = new Map<string, DocId>();
    for (const { screenKey } of ready.input.pages) {
      const page = ready.existing.get(screenKey);
      if (page) {
        if (!(await ownsSource(db, agent, "page", page.sourceDocId)))
          throw new NotFoundError("Page source not found");
        await assertSourceSize(db, "page", page.sourceDocId);
      }
      ids.set(screenKey, page?.sourceDocId ?? DocId.parse(randomUUID()));
    }
    return withLocks(agent, [...ids.values()].sort(), async () => {
      const current = new Map<DocId, PageSource>();
      for (const page of ready.existing.values()) {
        // Kept open: closing a source and reopening it right away for the write is never acknowledged.
        current.set(page.sourceDocId, pageSourceDoc(await agent.doc(page.sourceDocId)).toJSON());
      }
      const sources = planProposalSources(ready, current);
      assertNoProposalOrphans(await agent.project(), ready, sources);
      if (!ready.previous)
        await db.insert(docs).values(
          [...ids.values()].map((id) => ({
            id,
            kind: "page" as const,
            ownerId: agent.projectId,
            parentDocId: agent.rootDocId,
          })),
        );
      // Stay open for the rollback write too (see above).
      for (const id of ids.values()) await agent.doc(id);
      const written = new Map<DocId, PageSource>();
      let result: ReturnType<typeof publishProposal> | undefined;
      try {
        for (const { source, screenKey } of sources) {
          const id = ids.get(screenKey)!;
          await replace(
            agent,
            id,
            current.get(id) ?? { html: "", css: "", js: "", managedCss: "" },
            source,
          );
          written.set(id, source);
        }
        await agent.transact(agent.rootDocId, (doc) => {
          result = publishProposal(projectDoc(doc), ready, sources, ids, "agent");
        });
        return result!;
      } catch (error) {
        // Never undo a possibly acknowledged root write on a lost connection.
        if (!result) {
          if (!ready.previous) await db.delete(docs).where(inArray(docs.id, [...ids.values()]));
          else for (const [id, value] of written) await replace(agent, id, value, current.get(id)!);
        }
        throw error;
      }
    });
  });
}
