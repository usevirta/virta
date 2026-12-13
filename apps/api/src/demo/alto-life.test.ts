import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { compileComponents } from "@virta/components/definition";
import { expandHtml } from "@virta/components/expand";
import { renderTemplate } from "@virta/render";
import {
  Anchor,
  createProjectDoc,
  DocId,
  projectDoc,
  projectDocToJSON,
  tallyVotes,
  UserId,
  versionFields,
  type PageSource,
} from "@virta/schema";
import { buildWireframeReadModel, createBoard, readPageDatasets } from "@virta/schema/ops";
import { normalizeVids } from "@virta/schema/vid";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { DEFAULT_PROJECT_SETTINGS } from "../projects/projects.service";
import { buildAlto, screens } from "./alto";
import { prints } from "./alto-boards";
import { buildAltoLife } from "./alto-life";
import { fieldGuides } from "./alto-life-pages";
import { reviewNotes } from "./alto-life-review";
import { altoLibrary } from "./alto-system";
import { altoWorkshop, completeAltoWorkshop } from "./alto-workshop";

it("reopens the field guides, whiteboards, votes and comparisons at the release cut", async () => {
  let doc = createProjectDoc(
    { settings: DEFAULT_PROJECT_SETTINGS, libraryPrefix: "app" },
    "system",
  );
  const project = projectDoc(doc);
  createBoard(project);
  const authors = [
    UserId.parse(randomUUID()),
    UserId.parse(randomUUID()),
    UserId.parse(randomUUID()),
  ] as const;
  const assets = {
    photo: randomUUID(),
    font: randomUUID(),
    icons: { menu: randomUUID(), peak: randomUUID(), arrow: randomUUID() },
  };
  const library = randomUUID();
  const site = buildAlto(
    project,
    new Map(screens.map((name) => [name, DocId.parse(randomUUID())])),
    assets,
  );
  const workshop = altoWorkshop(
    project,
    authors[0],
    authors[1],
    assets.photo,
    site.collectionId,
    library,
  );
  const sources = new Map<DocId, PageSource>();
  const page = (source: PageSource) => {
    const id = DocId.parse(randomUUID());
    sources.set(id, source);
    return Promise.resolve(id);
  };
  await completeAltoWorkshop(workshop, {
    page,
    edit: (_, apply) => Promise.resolve(apply(project)),
    version: () => Promise.resolve(),
  });
  const names = new Set<string>();
  const counts = new Map<string, number>();
  let autos = 0;
  let previous = "";
  function capture() {
    const vector = Buffer.from(Y.encodeStateVector(doc)).toString("base64");
    expect(vector).not.toBe(previous);
    previous = vector;
    const next = new Y.Doc();
    Y.applyUpdate(next, Y.encodeStateAsUpdate(doc));
    doc.destroy();
    doc = next;
  }
  const life = await buildAltoLife(
    {
      page,
      edit: (_user, _actor, apply) => Promise.resolve(apply(projectDoc(doc))),
      version: (user, _actor, name, description) => {
        versionFields.parse({ name, description });
        expect(description).toMatch(/ (May|June) · /);
        counts.set(user, (counts.get(user) ?? 0) + 1);
        names.add(name);
        capture();
        return Promise.resolve({ id: randomUUID() });
      },
      auto: () => {
        autos++;
        capture();
        return Promise.resolve();
      },
    },
    authors,
    site,
    workshop.boardId,
    library,
    assets.photo,
    prints.map(() => randomUUID()),
  );
  expect(names.size).toBe(29);
  expect(counts.size).toBe(3);
  expect(Math.max(...counts.values())).toBeLessThan(18);
  expect(autos).toBe(2);
  const { boards, pages, snapshots } = projectDocToJSON(doc);
  const whiteboards = [workshop.boardId, life.map, life.mood, life.sprint];
  const nodes = whiteboards.flatMap((id) => Object.values(boards[id]!.nodes));
  expect(Object.values(boards).map((b) => b.name)).toEqual(
    expect.arrayContaining([
      "Trail planning workshop",
      "Hiker journey map",
      "Brand moodboard",
      "Sprint retro",
    ]),
  );
  expect(nodes.filter((n) => n.type === "section")).toHaveLength(20);
  expect(nodes.filter((n) => n.type === "image")).toHaveLength(10);
  expect(nodes.filter((n) => n.type === "frame")).toHaveLength(8);
  expect(nodes.filter((n) => n.type === "connector")).toHaveLength(57);
  expect(nodes.filter((n) => n.type === "shape")).toHaveLength(43);
  const website = Object.values(boards[site.boardId]!.nodes);
  expect(
    website.filter(
      (n) => n.type === "frame" && life.proofs.some((proof) => proof.pageId === n.pageId),
    ),
  ).toHaveLength(8);
  const notes = nodes.filter((n) => n.type === "sticky");
  expect(notes).toHaveLength(63);
  expect(notes.every((n) => n.parentId && n.author && n.text)).toBe(true);
  expect(new Set(notes.map((n) => n.author))).toEqual(new Set(authors));
  expect(
    nodes.filter(
      (n) =>
        n.type === "connector" && n.label && n.start.nodeId && n.end.nodeId && n.endCap === "arrow",
    ),
  ).toHaveLength(38);
  for (const id of [life.map, life.sprint]) {
    const session = boards[id]!.voting!;
    expect(session.active).toBe(false);
    expect(tallyVotes(session).total).toBe(9);
    expect(Math.max(...tallyVotes(session).totals.values())).toBe(3);
  }
  for (const [i, id] of life.sections.entries()) {
    const model = buildWireframeReadModel(projectDoc(doc), id);
    expect(model.brief.length).toBeGreaterThan(60);
    expect(model.screens).toHaveLength(1);
    expect(model.proposals.map((p) => p.status)).toEqual([i ? "active" : "adopted", "active"]);
    for (const proposal of model.proposals) {
      const page = pages[proposal.pages[0]!.pageId]!;
      expect(life.datasets[page.id]).toBe("wireframe");
      expect(
        renderTemplate(sources.get(page.sourceDocId)!.html, page.datasets.wireframe!),
      ).toContain(i ? "Rifugio Fanes" : "Pederü");
    }
  }
  const threads = reviewNotes(life, site.boardId, workshop.boardId);
  expect(threads).toHaveLength(20);
  expect(threads.filter((t) => t.followUp)).toHaveLength(4);
  for (const { anchor } of threads) {
    Anchor.parse(anchor);
    const board = boards[anchor.boardId]!;
    if (anchor.kind === "element") expect(board.nodes[anchor.frameId]?.type).toBe("frame");
    if (anchor.kind === "board")
      expect(
        Object.values(board.nodes).some(
          (n) =>
            n.type === "section" &&
            anchor.x >= n.x &&
            anchor.x <= n.x + n.w &&
            anchor.y >= n.y &&
            anchor.y <= n.y + n.h,
        ),
      ).toBe(true);
  }
  const { components } = compileComponents(
    altoLibrary().map(({ component, source }) => ({ ...component, ...source })),
  );
  for (const [i, guide] of fieldGuides.entries()) {
    const { pageId, frame } = life.proofs[i]!;
    expect(pages[pageId]?.name).toBe(guide.name);
    const rows = readPageDatasets(projectDoc(doc), pageId);
    expect(rows).toHaveLength(12);
    const source = sources.get(pages[pageId]!.sourceDocId)!;
    expect(normalizeVids(source.html).edits).toEqual([]);
    for (const { values } of rows) {
      const rendered = renderTemplate(source.html, values);
      expect(rendered).not.toContain("{{");
      expect(rendered).toContain("asset://@" + String(values.print));
      expect(expandHtml(rendered, components).diagnostics).toEqual([]);
    }
    const mobile = website.find((n) => n.type === "frame" && n.pageId === pageId && n.snapshotId);
    expect(mobile?.type).toBe("frame");
    if (mobile?.type !== "frame") throw new Error("Missing mobile proof");
    expect(mobile.dataset).not.toBe(frame.dataset);
    expect(snapshots[mobile.snapshotId!]!.actions).toMatchObject([
      { t: "click", target: { vid: "fieldtip" } },
    ]);
    expect(source.html).toContain('data-vid="fieldtip"');
    expect(life.datasets[pageId]).toBe(frame.dataset);
  }
  doc.destroy();
});
it("ships a distinct vector print for every contact sheet image", async () => {
  const svg = await Promise.all(
    prints.map(([name]) =>
      readFile(
        new URL("../../../../scripts/fixtures/demo/" + name + ".svg", import.meta.url),
        "utf8",
      ),
    ),
  );
  expect(new Set(svg).size).toBe(8);
  expect(svg.every((s) => s.includes('viewBox="0 0 500 300"'))).toBe(true);
});
