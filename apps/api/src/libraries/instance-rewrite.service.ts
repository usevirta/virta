import { randomUUID } from "node:crypto";
import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import {
  componentSourceDocId,
  instanceTagEdits,
  projectDoc,
  readComponents,
  updateComponentItem,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  applyStoredDoc,
  docs,
  users,
  docUpdates,
  loadDocState,
  lockDocUpdates,
  storedBytes,
  MAX_SOURCE_DOC_BYTES,
  type Db,
} from "@virta/schema/db";
import { ConflictError } from "@virta/schema/errors";
import { LockRegistry } from "@virta/schema/lock-registry";
import { and, eq, inArray, sql } from "drizzle-orm";
import * as Y from "yjs";
import { DocFlushService } from "../collab/doc-flush.service";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import type { Tx } from "../workspaces/access";
import type { Redis } from "ioredis";

export type ActorKind = "user" | "agent";
export type RewriteOperation = {
  operationId: string;
  held: Map<string, string>;
  actorKind: ActorKind;
};

function replacements(source: string, tags: ReadonlyMap<string, string>) {
  const edits = instanceTagEdits(source, tags);
  if (edits.some((edit) => edit.tag === ""))
    throw new ConflictError("The chosen version lacks a component used in the project");
  // Count opening tags only, even when the closing tag is omitted.
  const instances = edits.filter((edit) => source[edit.offset - 1] === "<").length;
  return { edits, instances };
}

export function rewriteInstances(
  html: Y.Text,
  tags: ReadonlyMap<string, string>,
  actorKind: ActorKind,
) {
  if (!html.doc) throw new ConflictError("Source document unavailable");
  const { edits, instances } = replacements(html.toJSON(), tags);
  if (!edits.length) return 0;
  html.doc.transact(() => {
    for (const edit of edits) {
      html.delete(edit.offset, edit.length);
      html.insert(edit.offset, edit.tag);
    }
  }, actorKind);
  return instances;
}

@Injectable()
export class InstanceRewriteService {
  private readonly locks: LockRegistry;
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(DocFlushService) private readonly flush: DocFlushService,
    @Inject(REDIS) redis: Redis,
  ) {
    this.locks = new LockRegistry(redis);
  }

  /** Hold source locks until the transaction commits or rolls back. */
  async transaction<T>(
    projectId: string,
    actorKind: ActorKind,
    run: (tx: Tx, operation: RewriteOperation) => Promise<T>,
  ) {
    const operationId = randomUUID();
    const held = new Map<string, string>();
    try {
      return await this.db.transaction(async (tx) => {
        const result = await run(tx, { operationId, held, actorKind });
        await Promise.all(
          [...held].map(([id, token]) => this.locks.heartbeat(projectId, id, operationId, token)),
        );
        return result;
      });
    } finally {
      await Promise.allSettled(
        [...held].map(([id, token]) => this.locks.release(projectId, id, operationId, token)),
      );
    }
  }

  async live(tx: Tx, docId: string) {
    try {
      await this.flush.flush(docId);
    } catch (error) {
      throw new ServiceUnavailableException("Live document state unavailable", { cause: error });
    }
    if ((await storedBytes(tx, docId)) > MAX_SOURCE_DOC_BYTES)
      throw new ConflictError("Project document exceeds the source size limit");
    const stored = await loadDocState(tx, docId);
    if (!stored) throw new ConflictError("Project document unavailable");
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    return { doc, version: stored.schemaVersion };
  }

  async persist(tx: Tx, docId: string, actorId: string, update: Uint8Array, actorKind: ActorKind) {
    await lockDocUpdates(tx, docId);
    await tx.insert(docUpdates).values({ docId, actorKind, actorId, update: Buffer.from(update) });
    // NOTIFY is delivered on commit. A collab holder merges the durable update into its live doc.
    await tx.execute(sql`select pg_notify('virta_library_copy', ${docId})`);
  }

  async rewrite(
    tx: Tx,
    projectId: string,
    rootDocId: string,
    userId: string,
    instanceTags: ReadonlyMap<string, string>,
    { operationId, held, actorKind }: RewriteOperation,
    // Copy persists the root together with the new components.
    copyTarget?: ProjectDocAccessor,
  ) {
    const target = copyTarget ?? projectDoc((await this.live(tx, rootDocId)).doc);
    const components = readComponents(target);
    let count = 0;
    const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
    const sources = await tx
      .select({ id: docs.id, kind: docs.kind })
      .from(docs)
      .where(
        and(
          eq(docs.ownerId, projectId),
          eq(docs.parentDocId, rootDocId),
          inArray(docs.kind, ["page", "component"]),
        ),
      )
      .orderBy(docs.id);
    const known = new Map(sources.map((source) => [source.id, source.kind]));
    for (const page of Object.values(target.pages.toJSON()))
      if (known.get(page.sourceDocId) !== "page")
        throw new ConflictError("Page source unavailable");
    for (const component of components)
      if (known.get(componentSourceDocId(rootDocId, component.id)) !== "component")
        throw new ConflictError("Component source unavailable");
    for (const { id, kind } of sources) {
      const grant = await this.locks.acquire(projectId, id, {
        actorId: operationId,
        actorKind,
        actorName: actor?.name ?? userId,
      });
      held.set(id, grant.token);
      const { doc } = await this.live(tx, id);
      const html = doc.getText(kind === "component" ? "template" : "html");
      const vector = Y.encodeStateVector(doc);
      const instances = rewriteInstances(html, instanceTags, actorKind);
      if (!instances) continue;
      count += instances;
      await this.persist(tx, id, userId, Y.encodeStateAsUpdate(doc, vector), actorKind);
    }
    const vector = Y.encodeStateVector(target.doc);
    let slotInstances = 0;
    for (const component of components) {
      for (const slot of component.slots) {
        if (!slot.default) continue;
        const { edits, instances } = replacements(slot.default, instanceTags);
        if (!instances) continue;
        let html = slot.default;
        for (const { offset, length, tag } of edits)
          html = html.slice(0, offset) + tag + html.slice(offset + length);
        if (
          !slot.id ||
          !updateComponentItem(target, component.id, "slots", slot.id, { default: html }, actorKind)
            .ok
        )
          throw new ConflictError("Component slot unavailable");
        slotInstances += instances;
      }
    }
    if (slotInstances && !copyTarget)
      await this.persist(
        tx,
        rootDocId,
        userId,
        Y.encodeStateAsUpdate(target.doc, vector),
        actorKind,
      );
    return count + slotInstances;
  }
}
