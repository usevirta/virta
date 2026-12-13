import { randomUUID } from "node:crypto";
import { compileComponents } from "@virta/components/definition";
import { expandHtml } from "@virta/components/expand";
import {
  createProjectDoc,
  DocId,
  projectDoc,
  projectDocToJSON,
  type PageSource,
} from "@virta/schema";
import { createBoard } from "@virta/schema/ops";
import { normalizeVids } from "@virta/schema/vid";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { DEFAULT_PROJECT_SETTINGS } from "../projects/projects.service";
import { buildAlto, prepareProducts, screens } from "./alto";
import { altoLibrary } from "./alto-system";

it("round-trips the Alto products, their published instances and playable routes", async () => {
  const kit = altoLibrary();
  const { components, diagnostics } = compileComponents(
    kit.map(({ component, source }) => ({ ...component, ...source })),
  );
  expect(diagnostics).toEqual([]);
  expect(components.size).toBe(30);
  for (const { component } of kit) {
    expect([...components.get(component.tag)!.template.slotNames].sort(), component.tag).toEqual(
      component.slots.map((slot) => slot.name).sort(),
    );
  }
  const sources = new Map<DocId, PageSource>();
  const apply = await prepareProducts(kit, (source) => {
    const id = DocId.parse(randomUUID());
    sources.set(id, source);
    return Promise.resolve(id);
  });
  expect(sources.size).toBe(34);
  const doc = createProjectDoc(
    { settings: DEFAULT_PROJECT_SETTINGS, libraryPrefix: "app" },
    "system",
  );
  const project = projectDoc(doc);
  createBoard(project);
  const site = buildAlto(
    project,
    new Map(screens.map((name) => [name, DocId.parse(randomUUID())])),
    {
      font: randomUUID(),
      photo: randomUUID(),
      icons: { menu: randomUUID(), peak: randomUUID(), arrow: randomUUID() },
    },
  );
  apply(project, site);
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  const { boards, pages, snapshots, tokens } = projectDocToJSON(copy);
  expect(Object.keys(tokens.collections)).toHaveLength(7);
  expect(Object.values(tokens.collections).flatMap((c) => Object.values(c.variables))).toHaveLength(
    63,
  );
  const products = Object.values(boards).filter((b) => b.id !== site.boardId);
  expect(products).toHaveLength(5);
  const triggers = new Set<string>(),
    presentations = new Set<string>(),
    actions = new Set<string>();
  const counts: Record<string, number[]> = {};
  let sheets = "";
  for (const board of products) {
    const frames = Object.values(board.nodes).filter((n) => n.type === "frame");
    counts[board.name] = [
      new Set(frames.map((f) => f.pageId)).size,
      frames.length,
      Object.keys(board.startingPoints).length,
      Object.keys(board.flows).length,
    ];
    for (const frame of frames) {
      const page = pages[frame.pageId]!;
      const { html } = sources.get(page.sourceDocId)!;
      expect(normalizeVids(html).edits, page.name).toEqual([]);
      const preview = expandHtml(html, components);
      expect(preview.diagnostics, page.name).toEqual([]);
      if (board.name !== "Design system")
        expect(preview.usedTags.length, page.name).toBeGreaterThan(0);
      if (board.name === "Design system") sheets += html;
      if (frame.snapshotId) {
        const state = snapshots[frame.snapshotId]!;
        expect(state.pageId).toBe(page.id);
        for (const action of state.actions)
          expect(html).toContain(
            `data-vid="${(action as { target: { vid: string } }).target.vid}"`,
          );
      }
    }
    for (const point of Object.values(board.startingPoints))
      expect(board.nodes[point.frameId]?.type).toBe("frame");
    for (const { from, to, trigger, presentation } of Object.values(board.flows)) {
      triggers.add(trigger);
      presentations.add(presentation);
      const frame = frames.find((f) => f.id === from.frameId)!;
      expect(sources.get(pages[frame.pageId]!.sourceDocId)!.html).toContain(
        `data-vid="${from.vid}"`,
      );
      if ("action" in to) actions.add(to.action);
      else expect(board.nodes[to.frameId]?.type).toBe("frame");
    }
  }
  expect(counts).toEqual({
    "Design system": [11, 11, 0, 0],
    "Alto · Booking app": [12, 15, 2, 45],
    "Alto · Guide dashboard": [6, 6, 1, 29],
    "Alto · Newsletter": [3, 6, 2, 6],
    "Alto · Winter campaign": [2, 4, 2, 4],
  });
  expect(triggers).toEqual(
    new Set(["click", "hover", "press", "submit", "keydown", "after-delay"]),
  );
  expect(presentations).toEqual(new Set(["navigate", "overlay", "swap"]));
  expect(actions).toEqual(new Set(["back", "close-overlay", "url"]));
  expect(Object.keys(snapshots)).toHaveLength(5);
  for (const [tag, component] of components) {
    const instances = sheets.match(new RegExp("<" + tag + "\\s[^>]*>", "g")) ?? [];
    expect(instances.length, tag).toBeGreaterThanOrEqual(
      component.variants.reduce((count, axis) => count * axis.values.length, 1),
    );
    for (const axis of component.variants)
      for (const value of axis.values)
        expect(
          instances.some((instance) => instance.includes(`${axis.name}="${value}"`)),
          tag,
        ).toBe(true);
  }
  doc.destroy();
  copy.destroy();
});
