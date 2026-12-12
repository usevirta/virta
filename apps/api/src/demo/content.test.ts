import { randomUUID } from "node:crypto";
import { addBoard, createProjectDoc, newId, projectDoc, projectDocToJSON } from "@virta/schema";
import { normalizeVids } from "@virta/schema/vid";
import { expect, it } from "vitest";
import { DEFAULT_PROJECT_SETTINGS } from "../projects/projects.service";
import { buildBoard } from "./board";
import { badge, catalog, screen, type Product } from "./content";
import { assertDemoOwnership } from "./workspace";

it.each(Object.keys(catalog) as Product[])("builds %s with playable source targets", (product) => {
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
    expect(Object.values(board.nodes).filter((n) => n.type === "shape" && n.parentId)).toHaveLength(
      6,
    );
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
});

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
