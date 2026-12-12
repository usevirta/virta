import { addPage, createPageSourceDoc, ImportId, Page, projectDoc } from "@virta/schema";
import { createCollection, createVariable } from "@virta/tokens";
import * as Y from "yjs";
import { fixture, catalog } from "./fixture";

export function emailFixture() {
  const base = fixture();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, base.root.state);
  const project = projectDoc(doc);
  const { collectionId, modeId } = createCollection(project, { name: "Brand" }, "system");
  createVariable(
    project,
    collectionId,
    { name: "accent", type: "color", values: { [modeId]: "#123456" } },
    "system",
  );
  project.imports.set(
    ImportId.parse("imp000000001"),
    { kind: "tailwind", version: "4.3.5", css: "" },
    "system",
  );
  const page = addPage(
    project,
    Page.parse({
      id: "000000000002",
      name: "Welcome",
      sourceDocId: "00000000-0000-4000-8000-000000000002",
      kind: "email",
      meta: { title: "Hello", tags: [] },
      attachments: [],
      deterministic: false,
      datasets: {},
    }),
    "system",
  );
  const source = createPageSourceDoc(
    {
      html: `<shop-card data-vid="abcdefgh" label="Shop"><b class="big" onclick="run()">Slot</b></shop-card>
    <p data-virta-test="id" class="virta-abcdefgh" style="padding:var(--space, 12px)">Hello</p>
    <a href="java&#10;script:run()">Link</a><script>run()</script><iframe srcdoc="bad"></iframe><unknown-tag>Text</unknown-tag>`,
      css: ":root{--ink:var(--accent)} p { color:red } shop-card > div b {font-weight:700}",
      managedCss: ".virta-abcdefgh {color:var(--ink); margin:var(--missing)}",
      js: "run()",
    },
    "system",
  );
  const sources = new Map(base.sources);
  sources.set(page.sourceDocId, Y.encodeStateAsUpdate(source));
  const state = Y.encodeStateAsUpdate(doc);
  source.destroy();
  doc.destroy();
  return { ...base, root: { ...base.root, state }, sources, catalog };
}

export function compileUtilities() {
  return Promise.resolve("@layer utilities { .big {font-size:20px} }");
}
