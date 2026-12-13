import { randomUUID } from "node:crypto";
import { compileComponents } from "@virta/components/definition";
import { expandHtml } from "@virta/components/expand";
import { renderTemplate } from "@virta/render";
import {
  addBoard,
  createProjectDoc,
  createComponent,
  DocId,
  newId,
  projectDoc,
  projectDocToJSON,
  tallyVotes,
  UserId,
} from "@virta/schema";
import { buildWireframeReadModel, createBoard } from "@virta/schema/ops";
import { normalizeVids } from "@virta/schema/vid";
import { generateStylesCss, generateTokenCss } from "@virta/tokens";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { DEFAULT_PROJECT_SETTINGS } from "../projects/projects.service";
import { altoSource, buildAlto, screens } from "./alto";
import { altoLibrary } from "./alto-system";
import { altoWorkshop, completeAltoWorkshop } from "./alto-workshop";
import { buildBoard } from "./board";
import { badge, catalog, pairedProjects, screen, type Product } from "./content";
import { assertDemoOwnership } from "./workspace";

it.each(Object.keys(pairedProjects) as Product[])(
  "builds %s with playable source targets",
  (product) => {
    const doc = createProjectDoc(
      { settings: DEFAULT_PROJECT_SETTINGS, libraryPrefix: "app" },
      "system",
    );
    const project = projectDoc(doc);
    const id = newId<"BoardId">();
    addBoard(
      project,
      { id, name: "Board", order: 0, nodes: {}, flows: {}, startingPoints: {} },
      "system",
    );
    buildBoard(
      project,
      product,
      [randomUUID(), randomUUID()],
      randomUUID(),
      randomUUID(),
      product === "ridge" ? randomUUID() : undefined,
      product === "relay" ? badge("app").component : undefined,
    );
    const json = projectDocToJSON(doc);
    const board = json.boards[id]!;
    expect(Object.keys(board.flows)).toHaveLength(2);
    expect(Object.keys(board.startingPoints)).toHaveLength(1);
    expect(Object.keys(json.pages)).toHaveLength(2);
    for (const detail of [false, true]) {
      const source = screen(product, detail);
      expect(normalizeVids(source.html).edits).toEqual([]);
      expect(source.html).toContain('data-vid="next0001"');
      expect(source.html).toContain('data-vid="main0001"');
      if (product === "relay") {
        expect(source.html).toContain('data-vid="filter01"');
        expect(Object.keys(json.snapshots)).toHaveLength(2);
        expect(source.css).toContain("#pending:checked");
      }
    }
    if (product === "loop") {
      expect(
        Object.values(board.nodes).filter((n) => n.type === "shape" && n.parentId),
      ).toHaveLength(6);
      expect(board.timer).toMatchObject({ endsAt: null, durationMs: 480000 });
      expect(board.voting?.active).toBe(false);
      expect(
        Object.values(board.voting!.votes)
          .flatMap((ballot) => Object.values(ballot))
          .reduce((a, b) => a + b, 0),
      ).toBe(3);
    }
    if (product === "post")
      expect(Object.values(json.pages).some((p) => p.kind === "email")).toBe(true);
    if (product === "ridge" || product === "post") {
      expect(Object.values(json.tokens.collections)[0]?.modes.map((m) => m.name)).toEqual([
        "Light",
        "Dark",
      ]);
    }
    if (product === "relay")
      expect(Object.values(board.flows).map((f) => f.animation)).toContain("smart");
    doc.destroy();
  },
);

it("requires the seed marker, original admin and only demo members, guests and project creators", () => {
  const admin = randomUUID(),
    other = randomUUID(),
    marker = { demoOwner: admin },
    member = { userId: admin, role: "admin" };
  const check = (
    settings: unknown,
    members = [member],
    guests = [{ userId: admin }],
    projects = [{ createdBy: admin }],
  ) => assertDemoOwnership(settings, admin, [admin], members, guests, projects);
  expect(() => check(marker)).not.toThrow();
  expect(() => check({})).toThrow();
  expect(() => check({ demoOwner: other })).toThrow();
  expect(() => check(marker, [])).toThrow();
  expect(() => check(marker, [member, { ...member, userId: other }])).toThrow();
  expect(() => check(marker, [member], [{ userId: other }])).toThrow();
  expect(() => check(marker, [member], [], [{ createdBy: other }])).toThrow();
});

it("renders Alto's published component definitions, slots, overrides and detached tag", () => {
  expect(Object.keys(catalog)).toHaveLength(5);
  expect(catalog.alto.name).toBe("Alto · Complete showcase");
  const kit = altoLibrary();
  const doc = createProjectDoc(
    { settings: DEFAULT_PROJECT_SETTINGS, libraryPrefix: "alto" },
    "system",
  );
  for (const { component } of kit)
    expect(createComponent(projectDoc(doc), component, {}, "user").ok).toBe(true);
  const library = projectDocToJSON(doc).library;
  const { components, diagnostics } = compileComponents(
    kit.map(({ component, source }) => ({ ...library.components[component.id]!, ...source })),
  );
  expect(diagnostics).toEqual([]);
  expect(components.get("alto-button")?.variants.map((axis) => axis.name)).toEqual([
    "kind",
    "size",
    "state",
  ]);
  expect(
    Object.values(library.components)
      .find((c) => c.tag === "alto-card")
      ?.slots.map((slot) => slot.name),
  ).toEqual(["heading", "", "action"]);
  const preview = expandHtml(
    "<alto-nav></alto-nav><alto-card></alto-card><alto-input></alto-input>",
    components,
  );
  expect(preview.diagnostics).toEqual([]);
  expect(preview.html).toMatch(
    /<strong[^>]*>Alto<\/strong><span[^>]*>Destinations<\/span><span[^>]*>Menu<\/span>/,
  );
  expect(preview.html).toContain("Fanes plateau");
  expect(preview.html).toContain('placeholder="you@example.com"');
  const used = new Set<string>();
  for (const name of screens) {
    const { html, css } = altoSource(name, kit);
    expect(normalizeVids(html).edits).toEqual([]);
    expect(css).toContain("@media");
    expect(html).toContain("asset://@alto");
    expect(html).toContain('name="trail/menu"');
    const result = expandHtml(html, components);
    expect(result.diagnostics).toEqual([]);
    expect(result.usedTags).toContain("alto-button");
    expect(result.usedTags).toContain("alto-nav");
    for (const tag of result.usedTags) used.add(tag);
    if (name === "Home") {
      expect(html).toContain("asset://@dolomites");
      expect(result.html).toContain('href="destinations.html"');
      expect(result.html).toContain("Explore trails");
    }
    if (name === "Booking") {
      expect(result.html).toContain('placeholder="walker@example.com"');
      expect(result.html).toContain("Fanes plateau · €145");
    }
    if (name === "About") {
      expect(html).toMatch(/<span [^>]*data-vid="localtag"[^>]*>Based in Badia<\/span>/);
      expect(html).not.toContain("<alto-tag");
    }
  }
  expect(used.size).toBe(5);
  doc.destroy();
});

it("persists Alto's modes, site, hotspots, recorded states and workshop proposals across edits", async () => {
  const doc = createProjectDoc(
    { settings: DEFAULT_PROJECT_SETTINGS, libraryPrefix: "app" },
    "system",
  );
  const project = projectDoc(doc);
  createBoard(project);
  const assets = {
    photo: randomUUID(),
    font: randomUUID(),
    icons: { menu: randomUUID(), arrow: randomUUID(), peak: randomUUID() },
  };
  const sources = new Map(screens.map((name) => [name, DocId.parse(randomUUID())]));
  const kit = altoLibrary();
  const html = new Map(screens.map((name) => [sources.get(name)!, altoSource(name, kit).html]));
  const site = buildAlto(project, sources, assets);
  const workshop = altoWorkshop(
    project,
    UserId.parse(randomUUID()),
    UserId.parse(randomUUID()),
    assets.photo,
    site.collectionId,
    randomUUID(),
  );
  const model = buildWireframeReadModel(project, workshop.sectionId);
  expect(model.brief).toContain("duration and price");
  expect(model.screens).toHaveLength(2);
  expect(model.links).toHaveLength(2);
  const versions: { name: string; pages: number }[] = [];
  const options = await completeAltoWorkshop(workshop, {
    page(source, actor) {
      expect(actor).toBe("agent");
      const id = DocId.parse(randomUUID());
      html.set(id, source.html);
      expect(source.html).not.toContain("data-wf");
      return Promise.resolve(id);
    },
    edit: (_actor, apply) => Promise.resolve(apply(project)),
    version(name = "auto") {
      versions.push({ name, pages: project.pages.ids().length });
      return Promise.resolve();
    },
  });
  expect(versions).toEqual([
    { name: "Trail workshop", pages: 6 },
    { name: "auto", pages: 8 },
    { name: "Photo-led booking adopted", pages: 8 },
    { name: "auto", pages: 10 },
  ]);
  expect(Object.values(options.datasets).sort()).toEqual([
    "Summer",
    "wireframe",
    "wireframe",
    "wireframe",
    "wireframe",
  ]);
  const restored = new Y.Doc();
  Y.applyUpdate(restored, Y.encodeStateAsUpdate(doc));
  const { tokens, library, pages, boards, snapshots } = projectDocToJSON(restored);
  const collection = tokens.collections[site.collectionId]!;
  expect(collection.modes.map((m) => m.name)).toEqual(["Light", "Dark", "High contrast"]);
  expect(Object.keys(collection.variables)).toHaveLength(19);
  const vars = generateTokenCss(tokens);
  expect(vars.issues).toEqual([]);
  expect(vars.css).toContain("--action: var(--ink)");
  expect(vars.css).toContain("--space-gutter: var(--space-large)");
  expect(vars.css).toContain("--radius-card: var(--radius-round)");
  expect(generateStylesCss(tokens).issues).toEqual([]);
  expect(Object.keys(tokens.textStyles)).toHaveLength(8);
  for (const styles of [tokens.gridStyles, tokens.effectStyles])
    expect(Object.keys(styles)).toHaveLength(5);
  expect(Object.values(library.fonts!)[0]?.family).toBe("Instrument Sans");
  expect(Object.values(library.iconSets)[0]?.icons).toEqual(assets.icons);
  const website = boards[site.boardId]!;
  const frames = Object.values(website.nodes).filter((n) => n.type === "frame");
  expect(frames).toHaveLength(14);
  const live = Object.values(pages).filter((p) => !p.origin);
  expect(live.map((p) => p.name).sort()).toEqual([...screens].sort());
  for (const page of live) {
    const pair = frames.filter((f) => f.pageId === page.id && !f.snapshotId);
    expect(pair.map((f) => f.viewport.width).sort((a, b) => a - b)).toEqual([390, 1440]);
    if (page.name === "Journal")
      for (const f of pair) expect(f.modes?.[collection.id]).toBe(collection.modes[1]!.id);
    if (page.name === "Trail detail") {
      expect(pair.every((f) => f.dataset === "Summer")).toBe(true);
      const source = html.get(page.sourceDocId)!;
      expect(source).toContain("{{trail}}");
      expect(renderTemplate(source, page.datasets["Summer"]!)).toContain("Fanes plateau");
    }
  }
  expect(
    Object.values(website.startingPoints)
      .map((s) => s.name)
      .sort(),
  ).toEqual(["Book a day hike", "Discover the Dolomites"]);
  expect(Object.values(website.flows).map((f) => f.animation)).toEqual(
    expect.arrayContaining(["smart", "dissolve", "slide-left"]),
  );
  expect(Object.values(website.flows).some((f) => "action" in f.to && f.to.action === "back")).toBe(
    true,
  );
  for (const board of Object.values(boards))
    for (const { from, to } of Object.values(board.flows)) {
      const frame = board.nodes[from.frameId]!;
      if (frame.type !== "frame") throw new Error("Missing frame");
      expect(html.get(pages[frame.pageId]!.sourceDocId)).toContain('data-vid="' + from.vid + '"');
      if ("frameId" in to)
        expect(board.nodes[to.frameId]).toMatchObject({
          type: "frame",
          viewport: { breakpointId: frame.viewport.breakpointId },
        });
    }
  expect(
    Object.values(snapshots)
      .map((s) => s.name)
      .sort(),
  ).toEqual(["Itinerary expanded", "Menu open"]);
  for (const snapshot of Object.values(snapshots)) {
    expect(frames.some((f) => f.snapshotId === snapshot.id && f.pageId === snapshot.pageId)).toBe(
      true,
    );
    expect(snapshot.actions).toMatchObject([{ t: "click" }]);
  }
  const board = boards[workshop.boardId]!;
  const nodes = Object.values(board.nodes);
  const stickies = nodes.filter((n) => n.type === "sticky");
  expect(stickies).toHaveLength(8);
  expect(new Set(stickies.map((s) => s.color)).size).toBe(5);
  expect(new Set(stickies.map((s) => s.author)).size).toBe(2);
  expect(
    nodes.filter(
      (n) => n.type === "connector" && n.start.nodeId && n.end.nodeId && n.endCap === "arrow",
    ),
  ).toHaveLength(15);
  expect(nodes.filter((n) => n.type === "section" && n.name)).toHaveLength(3);
  expect(nodes.filter((n) => n.type === "shape" && n.semantic)).toHaveLength(8);
  expect(nodes.some((n) => n.type === "image" && n.assetId === assets.photo)).toBe(true);
  expect(nodes.some((n) => n.type === "text" && n.text)).toBe(true);
  expect(board.timer).toMatchObject({ durationMs: 480000, endsAt: null });
  expect(board.voting?.active).toBe(false);
  expect(tallyVotes(board.voting!).total).toBe(6);
  const { proposals } = buildWireframeReadModel(projectDoc(restored), workshop.sectionId);
  expect(proposals).toMatchObject([
    { label: "A", status: "adopted" },
    { label: "B", status: "active" },
  ]);
  for (const proposal of proposals) {
    expect(proposal.pages).toHaveLength(2);
    for (const { pageId, screenKey } of proposal.pages)
      expect(pages[pageId]?.origin).toMatchObject({ proposalId: proposal.id, screenKey });
  }
  expect(Object.values(board.flows).filter((f) => f.wireframeConnectorId)).toHaveLength(4);
  restored.destroy();
  doc.destroy();
});
