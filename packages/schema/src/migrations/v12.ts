import * as Y from "yjs";
import { toY } from "../ydoc/accessors";
import { WireframeYShape } from "../ydoc/project-shapes";

/** Convert active and dormant section metadata once, retaining unknown fields. */
export function migrateToV12(doc: Y.Doc): void {
  for (const board of doc.getMap("boards").values()) {
    if (!(board instanceof Y.Map)) continue;
    const nodes: unknown = board.get("nodes");
    if (!(nodes instanceof Y.Map)) continue;
    for (const node of nodes.values()) {
      if (!(node instanceof Y.Map) || node.get("type") !== "section") continue;
      const meta: unknown = node.get("wireframe");
      if (meta && typeof meta === "object" && "proposals" in meta && Array.isArray(meta.proposals))
        node.set("wireframe", toY(meta, WireframeYShape));
    }
  }
}
