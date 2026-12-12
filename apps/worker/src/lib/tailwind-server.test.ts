import { runExport } from "@virta/export";
import {
  addPage,
  createPageSourceDoc,
  createProjectDoc,
  projectDoc,
  Page,
  ImportId,
} from "@virta/schema";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { compileTailwind, TailwindLimitError } from "./tailwind-server";

it("compiles only rendered page and reachable component classes using the project config", async () => {
  const root = createProjectDoc(
    {
      libraryPrefix: "shop",
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
    },
    "system",
  );
  const project = projectDoc(root);
  project.imports.set(
    ImportId.parse("imp000000001"),
    {
      kind: "tailwind",
      version: "4.3.5",
      css: '@plugin "unavailable"; @theme { --color-apple: green; }',
    },
    "system",
  );
  const page = Page.parse({
    id: "page00000001",
    sourceDocId: "00000000-0000-4000-8000-000000000001",
    kind: "screen",
    name: "Home",
    deterministic: false,
    attachments: [],
    meta: { tags: [] },
    datasets: { sale: { spacing: "p-4" } },
  });
  addPage(project, page, "system");
  const source = createPageSourceDoc(
    { html: '<shop-card class="{{spacing}} bg-apple"></shop-card>' },
    "system",
  );
  const { tree } = await runExport(
    {
      root: { docId: "ad950fa6-f226-43c6-a9bf-593f97521a71", state: Y.encodeStateAsUpdate(root) },
      sources: new Map([[page.sourceDocId, Y.encodeStateAsUpdate(source)]]),
      libraryComponents: [
        { tag: "shop-card", props: [], slots: [], template: '<div class="grid"></div>' },
        { tag: "shop-unused", props: [], slots: [], template: '<div class="flex"></div>' },
      ],
    },
    { datasets: { [page.id]: "sale" } },
    compileTailwind,
  );
  root.destroy();
  source.destroy();
  expect(tree.get("pages/home.html")).toContain('href="../styles/tailwind.css"');
  const css = tree.get("styles/tailwind.css");
  for (const selector of [".p-4", ".bg-apple", ".grid"]) expect(css).toContain(selector);
  for (const selector of [".flex", ".p-5"]) expect(css).not.toContain(selector);
  expect(await compileTailwind("", [])).not.toContain(".p-4");
});
it("never loads project modules or remote stylesheets", async () => {
  for (const config of ['@config "./config.js";', '@import "https://example.org/theme.css";'])
    await expect(compileTailwind(config, [])).rejects.toThrow();
});

it("limits source bytes and class count before starting compilation", async () => {
  await expect(compileTailwind("é".repeat(32769), [])).rejects.toThrow(
    new TailwindLimitError("Tailwind source exceeds 64 KiB"),
  );
  await expect(compileTailwind("", Array<string>(20001).fill("flex"))).rejects.toThrow(
    new TailwindLimitError("Tailwind input exceeds 20000 classes"),
  );
});

it("limits compiled bytes before returning CSS", async () => {
  const classes = Array.from({ length: 3000 }, (_, i) => `[--test-${i}:${"a".repeat(400)}]`);
  await expect(compileTailwind("", classes)).rejects.toThrow(
    new TailwindLimitError("Tailwind output exceeds 2 MiB"),
  );
});

it("terminates compilation at the deadline", async () => {
  await expect(compileTailwind("", ["grid"], 1)).rejects.toThrow(
    new TailwindLimitError("Tailwind compilation timed out after 1 ms"),
  );
});
