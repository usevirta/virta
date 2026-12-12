import { PAGE_SOURCE_FIELDS, type PageId, type ProjectDocAccessor } from "@virta/schema";
import { isSourceEdit } from "../../editor/code/source-undo";
import type { OpenSubdoc } from "../../collab/subdoc-pool";
import type { Transaction } from "yjs";

// Install once per connection, including reopens after a rejected write. A source may be
// opened before its proposal is published, so resolve its page on the first edit.
export function trackPageEdits(project: ProjectDocAccessor, open: OpenSubdoc): OpenSubdoc {
  return (id) => {
    const connection = open(id);
    let doc = connection.doc;
    let pageId: PageId | undefined;
    function onEdit(transaction: Transaction) {
      if (!transaction.local || !transaction.changed.size) return;
      const edited = PAGE_SOURCE_FIELDS.some((field) => {
        const text = doc.share.get(field);
        return (
          text && transaction.changed.has(text) && isSourceEdit(doc.getText(field), transaction)
        );
      });
      if (!edited) return;
      if (!pageId || project.pages.at(pageId)?.get("sourceDocId") !== id)
        pageId = project.pages
          .ids()
          .find((key) => project.pages.at(key)?.get("sourceDocId") === id);
      const page = pageId && project.pages.at(pageId);
      const origin = page?.get("origin");
      if (page && origin && !origin.detached)
        page.set("origin", { ...origin, detached: true }, "system");
    }
    doc.on("afterTransaction", onEdit);
    const stop = connection.subscribe(() => {
      if (doc === connection.doc) return;
      doc.off("afterTransaction", onEdit);
      doc = connection.doc;
      doc.on("afterTransaction", onEdit);
    });
    return {
      ...connection,
      get doc() {
        return connection.doc;
      },
      destroy() {
        stop();
        doc.off("afterTransaction", onEdit);
        connection.destroy();
      },
    };
  };
}
