import { createHash } from "node:crypto";
import {
  addComponent,
  addPage,
  AssetId,
  ComponentId,
  componentSourceDocId,
  createComponentSourceDoc,
  createPageSourceDoc,
  createProjectDoc,
  ImportId,
  Page,
  projectDoc,
} from "@virta/schema";
import * as Y from "yjs";
import type { ExportInput } from "../pipeline";

export const cardId = ComponentId.parse("card00000001");
export const docId = "ad950fa6-f226-43c6-a9bf-593f97521a71";
const external = AssetId.parse("135fb8a3-4f4f-4132-a716-cda372ca2765");
const bytes = new TextEncoder().encode('document.documentElement.dataset.imported = "yes";');
export const catalog = {
  assets: new Map([
    [external, { name: "vendor.js", mime: "text/javascript", bytes }],
    [
      "logo",
      {
        name: "brand.svg",
        mime: "image/svg+xml",
        bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      },
    ],
  ]),
  aliases: new Map([["brand", "logo"]]),
};

export function fixture(): ExportInput {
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
    ImportId.parse("vendor000001"),
    {
      kind: "esm",
      assetId: external,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      origins: [],
      registers: [],
    },
    "system",
  );
  const page = addPage(
    project,
    Page.parse({
      id: "000000000001",
      sourceDocId: "00000000-0000-4000-8000-000000000001",
      name: "Home",
      kind: "screen",
      deterministic: false,
      attachments: [],
      meta: { title: "Home", tags: [] },
      datasets: {},
    }),
    "system",
  );
  const source = createPageSourceDoc(
    {
      html: '<shop-card data-vid="abcdefgh" label="Shop" logo="asset://@brand"><b>Slot</b></shop-card>',
    },
    "system",
  );
  for (const [id, tag] of [
    [cardId, "shop-card"],
    [ComponentId.parse("card00000002"), "shop-unused"],
  ] as const) {
    addComponent(
      project,
      {
        id,
        tag,
        name: "Card",
        props: [
          { name: "label", type: "string" },
          { name: "logo", type: "asset", default: "asset://@brand" },
        ],
        slots: [{ name: "" }],
        encapsulation: "light",
      },
      "system",
    );
  }
  const card = createComponentSourceDoc(
    {
      template:
        '<div data-vid="ijklmnop">{{label}}<slot></slot><lib-badge></lib-badge><img src="{{logo}}"></div>',
      css: ":host {display:grid; background-image:url(asset://@brand)}",
      js: 'element.dataset.ready = "yes";',
    },
    "system",
  );
  const sources = new Map([
    [page.sourceDocId, Y.encodeStateAsUpdate(source)],
    [componentSourceDocId(docId, cardId), Y.encodeStateAsUpdate(card)],
  ]);
  const state = Y.encodeStateAsUpdate(root);
  for (const doc of [source, card, root]) doc.destroy();
  return {
    root: { state, docId },
    sources,
    libraryComponents: [
      { tag: "shop-card", props: [], slots: [], template: "overridden" },
      {
        tag: "lib-badge",
        props: [],
        slots: [],
        template: "<strong>Pinned</strong>",
        encapsulation: "shadow",
        css: "strong{font-weight:600}",
      },
      { tag: "lib-unused", props: [], slots: [], template: '<img src="asset://missing">' },
    ],
  };
}
