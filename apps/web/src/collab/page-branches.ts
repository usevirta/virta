import {
  Page,
  pageSourceDoc,
  pageSourceToJSON,
  transact,
  type PageSource,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  createPage,
  createFrameFromPage,
  readBoards,
  type PageOpsContext,
} from "@virta/schema/ops";
import * as Y from "yjs";
import type { Draft, DraftStore } from "./offline";
import type { SubdocPool } from "./subdoc-pool";
import type { PageLocks } from "../locks/page-locks";

export type BranchContext = {
  ops: PageOpsContext;
  pool: SubdocPool;
  locks: PageLocks;
  drafts: DraftStore;
};
export type Choice = "mine" | "theirs" | "both";

export function branchPage(project: ProjectDocAccessor, id: string) {
  for (const key of project.pages.ids()) {
    const parsed = Page.safeParse(project.pages.get(key));
    if (parsed.success && parsed.data.sourceDocId === id) return parsed.data;
  }
  return null;
}

export function branchSource(draft: Draft) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, draft.update, "restore");
    return pageSourceToJSON(doc);
  } finally {
    doc.destroy();
  }
}

function matches(doc: Y.Doc, source: PageSource) {
  const current = pageSourceDoc(doc);
  return current.fields.every((key) => current.get(key) === source[key]);
}

// Replace text under the current lease. Merging a divergent update would mix both versions.
export function replaceSources(doc: Y.Doc, value: PageSource, origin: "user" | "system" = "user") {
  const source = pageSourceDoc(doc);
  transact(doc, origin, () => {
    for (const field of source.fields)
      if (source.get(field) !== value[field]) source.replace(field, value[field], origin);
  });
}

/** Keep a page synced and locked until all related root changes have been published. */
export function retainWritablePage(context: Pick<BranchContext, "pool" | "locks">, id: string) {
  const handle = context.pool.acquire(id);
  const lease = context.locks.retain(id);
  if (lease.lock.getSnapshot().status === "held" && handle.connection.getSnapshot().readOnly)
    context.locks.recheck(id);
  function writable() {
    const state = handle.connection.getSnapshot();
    return (
      lease.lock.getSnapshot().status === "held" &&
      !state.readOnly &&
      state.openable &&
      state.status === "synced" &&
      !state.denied &&
      !state.failure &&
      !state.rejected
    );
  }
  function synced(expected?: Y.Doc) {
    return new Promise<Y.Doc>((resolve, reject) => {
      const timer = setTimeout(() => finish(false), 15000);
      const stopLock = lease.lock.subscribe(check);
      const stopDoc = handle.connection.subscribe(check);
      function finish(ok: boolean) {
        clearTimeout(timer);
        stopLock();
        stopDoc();
        if (ok) resolve(handle.doc);
        else reject(new Error("Page unavailable"));
      }
      function check() {
        const lock = lease.lock.getSnapshot().status;
        const state = handle.connection.getSnapshot();
        if (
          state.denied ||
          state.failure ||
          state.rejected ||
          lock === "denied" ||
          lock === "locked" ||
          lock === "error" ||
          (expected && (expected !== handle.doc || lock !== "held" || state.readOnly))
        )
          return finish(false);
        if (writable()) finish(true);
      }
      check();
    });
  }
  return {
    synced,
    check(doc: Y.Doc, value: PageSource) {
      if (doc !== handle.doc || !writable() || !matches(doc, value))
        throw new Error("Page changed");
    },
    release() {
      lease.release();
      handle.release();
    },
  };
}

async function write(context: BranchContext, id: string, value: PageSource, reviewed?: PageSource) {
  const page = retainWritablePage(context, id);
  try {
    const doc = await page.synced();
    if (reviewed && !branchPage(context.ops.project, id)) throw new Error("Page removed");
    page.check(doc, reviewed ?? pageSourceToJSON(doc));
    replaceSources(doc, value);
    await page.synced(doc);
    page.check(doc, value);
  } finally {
    page.release();
  }
}

export async function resolveBranch(
  context: BranchContext,
  draft: Draft,
  choice: Choice,
  reviewed: PageSource,
  copyName: string,
) {
  const { ops, drafts } = context;
  if (!drafts.getSnapshot().includes(draft)) return;
  const page = branchPage(ops.project, draft.docId);
  if (choice === "mine") {
    if (!page) throw new Error("Page removed");
    await write(context, draft.docId, branchSource(draft), reviewed);
  }
  if (choice === "both") {
    // Publish the page entry only once its new source has been stored.
    const api = {
      ...ops.api,
      create: async (projectId: string) => {
        const id = await ops.api.create(projectId);
        await write(context, id, branchSource(draft));
        return id;
      },
    };
    await createPage({ ...ops, api }, { name: copyName, kind: page?.kind }, (added) => {
      if (!page) return;
      for (const board of readBoards(ops.project)) {
        const nodes = ops.project.boards.at(board.id)?.record("nodes");
        for (const key of nodes?.ids() ?? []) {
          const node = nodes?.get(key);
          if (node?.type === "frame" && node.pageId === page.id) {
            createFrameFromPage(ops.project, board.id, {
              pageId: added.id,
              at: { x: node.x, y: node.y + node.h + 160 },
            });
            return;
          }
        }
      }
    });
  }
  drafts.discard(draft.id);
}
