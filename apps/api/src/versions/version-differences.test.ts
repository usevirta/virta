import { addPage, ComponentId, createComponent, DocId, PageId } from "@virta/schema";
import { projectWith } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { versionDifferences } from "./version-differences";

it("describes the changes a restore would make, including source-only edits", async () => {
  const rootId = DocId.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd"),
    source = DocId.parse("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
  const saved = projectWith([]),
    live = projectWith([]);
  for (const project of [saved, live]) {
    addPage(
      project,
      {
        id: PageId.parse("page00000001"),
        name: "Home",
        sourceDocId: source,
        meta: { tags: [] },
        attachments: [],
        datasets: {},
        kind: "screen",
        deterministic: false,
      },
      "system",
    );
  }
  for (const [project, id, name] of [
    [saved, "card00000001", "Card"],
    [live, "hero00000001", "Hero"],
  ] as const) {
    const prefix = project.library.get("prefix");
    expect(
      createComponent(
        project,
        {
          id: ComponentId.parse(id),
          name,
          tag: prefix + "-" + name.toLowerCase(),
          props: [],
          slots: [],
          variants: [],
        },
        {},
        "system",
      ).ok,
    ).toBe(true);
  }
  const page = new Y.Doc();
  page.getText("html").insert(0, "Original");
  const encode = (doc: Y.Doc) => Buffer.from(Y.encodeStateAsUpdate(doc));
  const snapshot = {
    root: { docId: rootId, state: encode(saved.doc) },
    sources: new Map([[source, encode(page)]]),
  };
  page.getText("html").insert(0, "Edit");
  const result = await versionDifferences(
    (id) => Promise.resolve({ checkpoint: encode(id === rootId ? live.doc : page), updates: [] }),
    snapshot,
  );
  expect(result).toEqual([
    { id: "page/page00000001", kind: "page", name: "Home", change: "changed" },
    { id: "component/hero00000001", kind: "component", name: "Hero", change: "removed" },
    { id: "component/card00000001", kind: "component", name: "Card", change: "added" },
  ]);
});
