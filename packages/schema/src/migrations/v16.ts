import * as Y from "yjs";
import { WireframeProposal } from "../doc/wireframe";

/** Recover legacy competing adoptions in shared list order, including dormant sections. */
export function migrateToV16(doc: Y.Doc): void {
  for (const board of doc.getMap("boards").values()) {
    if (!(board instanceof Y.Map)) continue;
    const nodes: unknown = board.get("nodes");
    if (!(nodes instanceof Y.Map)) continue;
    for (const node of nodes.values()) {
      if (!(node instanceof Y.Map) || node.get("type") !== "section") continue;
      const fields: unknown = node.get("wireframe");
      if (!(fields instanceof Y.Map) || fields.has("adoption")) continue;
      const list: unknown = fields.get("proposals");
      if (!(list instanceof Y.Array)) continue;
      const proposals = WireframeProposal.array().safeParse(list.toArray()).data;
      if (!proposals) continue;
      const chosen = proposals.find((p) => p.status === "adopted");
      const seen = new Set<string>();
      const duplicates: number[] = [];
      proposals.forEach(({ id }, index) => {
        if (seen.has(id)) duplicates.push(index);
        seen.add(id);
      });
      for (const index of duplicates.reverse()) list.delete(index, 1);
      if (chosen)
        fields.set("adoption", {
          adoptedId: chosen.id,
          archivedIds: [
            ...new Set(
              proposals.filter((p) => p.id !== chosen.id && p.status !== "active").map((p) => p.id),
            ),
          ],
          deletedIds: [],
        });
    }
  }
}
