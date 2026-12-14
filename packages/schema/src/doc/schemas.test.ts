import { describe, expect, it } from "vitest";
import { Board } from "./board";
import {
  boardFixture,
  flowFixture,
  ids,
  nodeFixtures,
  omit,
  pageFixture,
  pageSourceFixture,
  projectFixture,
  snapshotFixture,
} from "./fixtures";
import { Flow } from "./flow";
import { Node, NodeType } from "./nodes";
import { Page, PageSource } from "./page";
import { ProjectDoc } from "./project";
import { Snapshot } from "./snapshot";
import { EffectStyle, MAX_EFFECTS_PER_STYLE } from "./tokens";

describe("Node", () => {
  it("has a fixture for every node type", () => {
    expect(Object.keys(nodeFixtures).sort()).toEqual([...NodeType.options].sort());
  });

  it.each(Object.entries(nodeFixtures))("parses a valid %s", (_type, fixture) => {
    expect(Node.parse(fixture)).toMatchObject(fixture as object);
  });

  it("rejects an unknown discriminant", () => {
    expect(Node.safeParse({ ...(nodeFixtures.text as object), type: "blob" }).success).toBe(false);
  });

  it("rejects a node whose fields belong to another type", () => {
    expect(Node.safeParse({ ...(nodeFixtures.text as object), type: "image" }).success).toBe(false);
  });

  it.each([
    ["frame", "pageId"],
    ["sticky", "color"],
    ["text", "fontSize"],
    ["shape", "shape"],
    ["connector", "end"],
    ["freehand", "points"],
    ["image", "assetId"],
    ["section", "role"],
  ])("rejects a %s without %s", (type, field) => {
    expect(Node.safeParse(omit(nodeFixtures[type], field)).success).toBe(false);
  });

  it("rejects missing base fields", () => {
    expect(Node.safeParse(omit(nodeFixtures.group, "locked")).success).toBe(false);
  });

  it("rejects invalid wireframe fields", () => {
    const shape = nodeFixtures.shape as object;
    expect(Node.safeParse({ ...shape, semantic: "unknown-block" }).success).toBe(false);
    expect(Node.safeParse({ ...shape, repeat: 1 }).success).toBe(false);
  });
});

describe("Flow", () => {
  it("parses a valid flow and accepts action targets", () => {
    expect(Flow.safeParse(flowFixture).success).toBe(true);
    expect(Flow.safeParse({ ...flowFixture, to: { action: "back" } }).success).toBe(true);
  });

  it("rejects an invalid trigger or missing target", () => {
    expect(Flow.safeParse({ ...flowFixture, trigger: "swipe" }).success).toBe(false);
    expect(Flow.safeParse(omit(flowFixture, "to")).success).toBe(false);
  });
});

describe("Page and Snapshot", () => {
  it("parses valid fixtures", () => {
    expect(Page.safeParse(pageFixture).success).toBe(true);
    expect(Snapshot.safeParse(snapshotFixture).success).toBe(true);
  });

  it("accepts only a boolean when the page specifies allowFrames", () => {
    expect(Page.parse(pageFixture)).not.toHaveProperty("allowFrames");
    for (const allowFrames of [true, false]) {
      expect(Page.parse({ ...pageFixture, allowFrames }).allowFrames).toBe(allowFrames);
    }
    expect(Page.safeParse({ ...pageFixture, allowFrames: "true" }).success).toBe(false);
  });

  it("rejects an invalid page kind or a missing or invalid source doc id", () => {
    expect(Page.safeParse({ ...pageFixture, kind: "popup" }).success).toBe(false);
    expect(Page.safeParse(omit(pageFixture, "sourceDocId")).success).toBe(false);
    expect(Page.safeParse({ ...pageFixture, sourceDocId: "page00000001" }).success).toBe(false);
  });

  it("parses a page source and rejects a missing field", () => {
    expect(PageSource.parse(pageSourceFixture)).toEqual(pageSourceFixture);
    expect(PageSource.safeParse(omit(pageSourceFixture, "managedCss")).success).toBe(false);
  });

  it("rejects a snapshot without actions", () => {
    expect(Snapshot.safeParse(omit(snapshotFixture, "actions")).success).toBe(false);
  });
});

describe("Board and ProjectDoc", () => {
  it("parses valid fixtures", () => {
    expect(Board.safeParse(boardFixture).success).toBe(true);
    expect(ProjectDoc.safeParse(projectFixture).success).toBe(true);
  });

  it("rejects a board with an invalid node inside", () => {
    const bad = {
      ...boardFixture,
      nodes: { [ids.frame]: { type: "frame" } },
    };
    expect(Board.safeParse(bad).success).toBe(false);
  });

  it("rejects a project without meta.schemaVersion", () => {
    const bad = { ...projectFixture, meta: { settings: projectFixture.meta.settings } };
    expect(ProjectDoc.safeParse(bad).success).toBe(false);
  });
});

describe("EffectStyle", () => {
  const blur = (radius: number) => ({ type: "layer-blur" as const, radius });

  it("reads effects sorted by their stored order and drops the order field", () => {
    const parsed = EffectStyle.parse({
      id: "effectstyle1",
      name: "E",
      effects: [{ ...blur(1), order: 5 }, { ...blur(2), order: 0.5 }, blur(3)],
    });
    expect(parsed.effects).toEqual([blur(2), blur(3), blur(1)]);
  });

  it("caps the number of effects", () => {
    const effects = Array.from({ length: MAX_EFFECTS_PER_STYLE + 1 }, (_, i) => blur(i));
    expect(EffectStyle.safeParse({ id: "effectstyle1", name: "E", effects }).success).toBe(false);
    expect(
      EffectStyle.safeParse({ id: "effectstyle1", name: "E", effects: effects.slice(1) }).success,
    ).toBe(true);
  });
});
