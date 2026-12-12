import { readFile } from "node:fs/promises";
import { usedComponentDefinitions, type FrameComponentDefinition } from "@virta/render";
import {
  componentSourceDocId,
  componentSourceToJSON,
  renderableComponents,
  type ProjectDocAccessor,
} from "@virta/schema";
import { applyStoredDoc, docs, loadDocState, type Db } from "@virta/schema/db";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";

let engine: string | undefined;

/** Load transitive masters as their tags are discovered in templates, slots and setup scripts. */
export async function thumbnailComponents(
  db: Db,
  rootDocId: string,
  project: ProjectDocAccessor,
  texts: string[],
  linked: readonly FrameComponentDefinition[],
) {
  const own = renderableComponents(project).map((component) => ({
    ...component,
    template: "",
    js: "",
    css: "",
    docId: componentSourceDocId(rootDocId, component.id),
  }));
  const definitions: (FrameComponentDefinition & { docId: string | null })[] = [
    ...own,
    ...linked.map((component) => ({ ...component, docId: null })),
  ];
  const loaded = new Set<string>();
  for (;;) {
    const used = usedComponentDefinitions(definitions, texts);
    const missing = used.filter(
      (component): component is FrameComponentDefinition & { docId: string } =>
        component.docId !== null && !loaded.has(component.docId),
    );
    if (!missing.length) {
      if (!used.length) return { componentDocIds: [] };
      engine ??= await readFile(new URL(import.meta.resolve("#component-engine")), "utf8");
      return {
        componentDocIds: [...loaded],
        componentEngine: engine,
        componentDefinitions: used.map(
          ({
            tag,
            props,
            slots,
            variants,
            encapsulation,
            template,
            css,
            js,
          }): FrameComponentDefinition => ({
            tag,
            props,
            slots,
            variants,
            encapsulation,
            template,
            css,
            js,
          }),
        ),
      };
    }
    for (const component of missing) {
      loaded.add(component.docId);
      const [row] = await db
        .select({ id: docs.id })
        .from(docs)
        .where(
          and(
            eq(docs.id, component.docId),
            eq(docs.kind, "component"),
            eq(docs.parentDocId, rootDocId),
          ),
        );
      if (!row) continue;
      const state = await loadDocState(db, row.id);
      if (!state) continue;
      const doc = new Y.Doc();
      try {
        applyStoredDoc(doc, state);
        Object.assign(component, componentSourceToJSON(doc));
      } finally {
        doc.destroy();
      }
    }
  }
}
