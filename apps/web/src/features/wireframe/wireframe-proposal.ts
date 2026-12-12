import { can, ForbiddenError, pageSourceToJSON, type DocId, type PageSource } from "@virta/schema";
import {
  assertNoProposalOrphans,
  prepareProposal,
  planProposalSources,
  publishProposal,
  type ProposalInput,
} from "@virta/schema/ops";
import { replaceSources, retainWritablePage, type BranchContext } from "../../collab/page-branches";
import type * as Y from "yjs";

export async function createWireframeProposal(
  context: Pick<BranchContext, "ops" | "locks" | "pool">,
  input: ProposalInput,
) {
  const { ops } = context;
  if (!can(ops.role, "editProject")) throw new ForbiddenError();
  const ready = prepareProposal(ops.project, input);
  if (ready.status === "confirmation-required") return ready;
  const ids = new Map<string, DocId>();
  const handles = new Map<DocId, ReturnType<typeof retainWritablePage>>();
  const docs = new Map<DocId, Y.Doc>();
  const current = new Map<DocId, PageSource>();
  const written = new Map<DocId, PageSource>();
  try {
    for (const { screenKey } of ready.input.pages) {
      const id =
        ready.existing.get(screenKey)?.sourceDocId ?? (await ops.api.create(ops.projectId));
      ids.set(screenKey, id);
    }
    for (const id of [...ids.values()].sort()) {
      const page = retainWritablePage(context, id);
      handles.set(id, page);
      const doc = await page.synced();
      docs.set(id, doc);
      current.set(id, pageSourceToJSON(doc));
    }
    const sources = planProposalSources(ready, current);
    assertNoProposalOrphans(ops.project, ready, sources);
    for (const [id, page] of handles) page.check(docs.get(id)!, current.get(id)!);
    for (const { screenKey, source } of sources) {
      const id = ids.get(screenKey)!;
      replaceSources(docs.get(id)!, source, "system");
      written.set(id, source);
    }
    await Promise.all([...handles].map(([id, page]) => page.synced(docs.get(id))));
    for (const [id, page] of handles) page.check(docs.get(id)!, written.get(id)!);
    return publishProposal(ops.project, ready, sources, ids, "user");
  } catch (error) {
    if (ready.previous) {
      await Promise.allSettled(
        [...written].map(async ([id, value]) => {
          const page = handles.get(id)!;
          const doc = docs.get(id)!;
          page.check(doc, value);
          replaceSources(doc, current.get(id)!, "system");
          await page.synced(doc);
        }),
      );
    }
    throw error;
  } finally {
    for (const handle of handles.values()) handle.release();
  }
}
