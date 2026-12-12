import {
  addComponent,
  addPage,
  ComponentId,
  componentSourceDocId,
  DocId,
  ImportId,
  PageId,
  projectDoc,
} from "@virta/schema";
import { expect, it, vi } from "vitest";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { createTailwindStore } from "./useTailwindCss";
import type { CompileRequest } from "./protocol";

it("loads one worker only while imported and debounces all project sources including unopened pages and masters", () => {
  vi.useFakeTimers();
  const postMessage = vi.fn<(request: CompileRequest) => void>();
  const terminate = vi.fn();
  const start = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      postMessage = postMessage;
      terminate = terminate;
      constructor() {
        start();
      }
    },
  );
  const doc = projectFixture();
  const project = projectDoc(doc);
  const collab = fakeCollab(doc);
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc);
  const root = crypto.randomUUID();
  const comp = ComponentId.parse("comp00000001");
  const master = componentSourceDocId(root, comp);
  const pageIds = ["page00000001", "page00000002"].map((id) => {
    const sourceDocId = DocId.parse(crypto.randomUUID());
    addPage(
      project,
      {
        id: PageId.parse(id),
        name: id,
        sourceDocId,
        kind: "screen",
        deterministic: false,
        attachments: [],
        datasets: {},
        meta: { tags: [] },
      },
      "system",
    );
    return sourceDocId;
  });
  addComponent(
    project,
    { id: comp, tag: "app-card", name: "Card", props: [], slots: [], encapsulation: "light" },
    "system",
  );
  const store = createTailwindStore(project, pool, root);
  const off = store.subscribe(vi.fn());
  const second = store.subscribe(vi.fn());
  try {
    expect(start).not.toHaveBeenCalled();
    expect(pool.openDocIds()).toEqual([]);
    const id = ImportId.parse("tailwindcss4");
    project.imports.set(id, { kind: "tailwind", version: "4", css: "" }, "user");
    expect(start).toHaveBeenCalledTimes(1);
    expect(pool.openDocIds().sort()).toEqual([...pageIds, master].sort());
    for (const [i, page] of pageIds.entries())
      collab.subdoc(page)!.getText("html").insert(0, `<b class="p-${i}">`);
    collab.subdoc(master)!.getText("template").insert(0, '<i class="grid">');
    expect(postMessage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0]?.[0].sources.sort()).toEqual([
      '<b class="p-0">',
      '<b class="p-1">',
      '<i class="grid">',
    ]);
    project.imports.delete(id, "user");
    expect(terminate).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(200);
    expect(postMessage).toHaveBeenCalledTimes(1);
  } finally {
    second();
    off();
    pool.destroy();
    connection.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
