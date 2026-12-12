import * as Y from "yjs";

/** Earlier readers accepted a leftover column count after switching away from grid. */
export function migrateToV13(doc: Y.Doc): void {
  for (const board of doc.getMap("boards").values()) {
    if (!(board instanceof Y.Map)) continue;
    const nodes: unknown = board.get("nodes");
    if (!(nodes instanceof Y.Map)) continue;
    for (const node of nodes.values()) {
      if (!(node instanceof Y.Map) || node.get("type") !== "shape") continue;
      const layout: unknown = node.get("layout");
      if (
        layout &&
        typeof layout === "object" &&
        "kind" in layout &&
        layout.kind !== "grid" &&
        "columns" in layout
      ) {
        const cleaned = { ...layout };
        Reflect.deleteProperty(cleaned, "columns");
        node.set("layout", cleaned);
      }
    }
  }
}
