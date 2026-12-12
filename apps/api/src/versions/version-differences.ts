import { isDeepStrictEqual } from "node:util";
import { componentSourceDocId, projectDoc } from "@virta/schema";
import { applyStoredDoc, type StoredDoc } from "@virta/schema/db";
import * as Y from "yjs";
import type { ProjectSnapshot } from "@virta/schema/db/project-versions";

function entries(root: Y.Doc, rootId: string) {
  const project = projectDoc(root);
  const components = project.library.record("components");
  const result = new Map<
    string,
    { kind: "page" | "component"; name: string; metadata: unknown; source: string }
  >();
  for (const id of project.pages.ids()) {
    const page = project.pages.get(id);
    if (page)
      result.set("page/" + id, {
        kind: "page",
        name: page.name,
        metadata: page,
        source: page.sourceDocId,
      });
  }
  for (const id of components?.ids() ?? []) {
    const component = components?.get(id);
    if (component)
      result.set("component/" + id, {
        kind: "component",
        name: component.name,
        metadata: component,
        source: componentSourceDocId(rootId, id),
      });
  }
  return result;
}
function text(doc: Y.Doc) {
  return Object.fromEntries(
    [...doc.share.keys()].map((k) => [k, doc.getText(k).toJSON()] as const).filter(([, v]) => v),
  );
}
export async function versionDifferences(
  load: (id: string) => Promise<Pick<StoredDoc, "checkpoint" | "updates"> | null>,
  { root, sources }: ProjectSnapshot,
) {
  const compare = async <T>(
    id: string,
    state: Uint8Array,
    read: (live: Y.Doc, saved: Y.Doc) => T,
  ) => {
    const stored = await load(id);
    const a = new Y.Doc(),
      b = new Y.Doc();
    try {
      if (stored) applyStoredDoc(a, stored);
      Y.applyUpdate(b, state);
      return read(a, b);
    } finally {
      a.destroy();
      b.destroy();
    }
  };
  const [current, saved] = await compare(
    root.docId,
    root.state,
    (a, b) => [entries(a, root.docId), entries(b, root.docId)] as const,
  );
  const differences = [];
  for (const id of new Set([...current.keys(), ...saved.keys()])) {
    const a = current.get(id),
      b = saved.get(id),
      entry = b ?? a!;
    const state = sources.get(entry.source);
    if (
      a &&
      b &&
      isDeepStrictEqual(a.metadata, b.metadata) &&
      (!state ||
        (await compare(entry.source, state, (live, old) =>
          isDeepStrictEqual(text(live), text(old)),
        )))
    )
      continue;
    differences.push({
      id,
      kind: entry.kind,
      name: entry.name,
      change: !a ? "added" : !b ? "removed" : "changed",
    });
  }
  return differences;
}
