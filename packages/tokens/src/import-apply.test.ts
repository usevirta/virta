import { NotFoundError, createProjectDoc, projectDoc, projectDocToJSON } from "@virta/schema";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { importDtcg } from "./dtcg/import";
import { planImport } from "./import-merge";
import { readTokenSet } from "./normalize";
import {
  addMode,
  applyImportPlan,
  createCollection,
  createVariable,
  deleteCollection,
  setValue,
} from "./ops";

function setup() {
  const doc = createProjectDoc(
    {
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
      libraryPrefix: "v",
    },
    "system",
  );
  const project = projectDoc(doc);
  const { collectionId, modeId } = createCollection(project, { name: "Theme" }, "user");
  const bg = createVariable(project, collectionId, { name: "color/bg", type: "color" }, "user");
  setValue(project, collectionId, bg.id, modeId, "#111111", "user");
  return { doc, project, collectionId };
}

const file = {
  name: "t.json",
  content: {
    Theme: {
      $extensions: { "com.virta.collection": { modes: ["Mode 1", "Dark"], defaultMode: "Mode 1" } },
      color: {
        $type: "color",
        bg: { $value: "#ffffff", $extensions: { "com.virta.modes": { Dark: "#000000" } } },
        fresh: { $value: "#abcdef" },
      },
    },
    Extra: { size: { $type: "number", $value: 4 } },
  },
};

describe("applyImportPlan", () => {
  it("adds collections, modes and variables and overwrites a conflict", () => {
    const { project, collectionId } = setup();
    const plan = planImport(readTokenSet(project).tokens, importDtcg([file]).tokens, "overwrite");
    applyImportPlan(project, plan, "user");
    const { collections } = readTokenSet(project).tokens;
    expect(Object.values(collections).map((c) => c.name)).toEqual(["Theme", "Imported"]);
    const theme = collections[collectionId]!;
    expect(theme.modes.map((m) => m.name)).toEqual(["Mode 1", "Dark"]);
    const bg = Object.values(theme.variables).find((v) => v.name === "color/bg")!;
    expect(Object.values(bg.values)).toEqual(["#ffffff", "#000000"]);
    expect(Object.values(theme.variables).map((v) => v.name)).toContain("color/fresh");
  });

  it("keeps the existing value with the skip policy", () => {
    const { project, collectionId } = setup();
    const plan = planImport(readTokenSet(project).tokens, importDtcg([file]).tokens, "skip");
    applyImportPlan(project, plan, "user");
    const theme = readTokenSet(project).tokens.collections[collectionId]!;
    const bg = Object.values(theme.variables).find((v) => v.name === "color/bg")!;
    expect(Object.values(bg.values)[0]).toBe("#111111");
    expect(Object.values(bg.values)).toHaveLength(2);
  });

  it("keeps a concurrent edit of another mode of an overwritten variable", () => {
    const { doc, project, collectionId } = setup();
    const dark = addMode(project, collectionId, "Dark", "user");
    const peerDoc = new Y.Doc();
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc));
    const peer = projectDoc(peerDoc);
    const bg = Object.values(readTokenSet(project).tokens.collections[collectionId]!.variables)[0]!;
    setValue(peer, collectionId, bg.id, dark, "#999999", "user");

    const plan = planImport(
      readTokenSet(project).tokens,
      importDtcg(
        [
          {
            name: "t.json",
            content: { color: { bg: { $type: "color", $value: "#ffffff" } } },
          },
        ],
        { collectionName: "Theme" },
      ).tokens,
      "overwrite",
    );
    applyImportPlan(project, plan, "user");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peerDoc));
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc));
    const merged = Object.values(
      readTokenSet(project).tokens.collections[collectionId]!.variables,
    ).find((v) => v.name === "color/bg")!;
    expect(Object.values(merged.values).sort()).toEqual(["#999999", "#ffffff"]);
    expect(projectDocToJSON(doc).tokens).toEqual(projectDocToJSON(peerDoc).tokens);
  });

  it("throws and writes nothing when the target collection was deleted", () => {
    const { doc, project, collectionId } = setup();
    const plan = planImport(readTokenSet(project).tokens, importDtcg([file]).tokens, "overwrite");
    deleteCollection(project, collectionId, "user", { force: true });
    const before = JSON.stringify(projectDocToJSON(doc).tokens);
    expect(() => {
      applyImportPlan(project, plan, "user");
    }).toThrow(NotFoundError);
    expect(JSON.stringify(projectDocToJSON(doc).tokens)).toBe(before);
  });

  it("points imported aliases at the variable they name", () => {
    const { project, collectionId } = setup();
    const plan = planImport(
      readTokenSet(project).tokens,
      importDtcg(
        [
          {
            name: "t.json",
            content: {
              color: {
                $type: "color",
                bg: { $value: "#ffffff" },
                link: { $value: "{color.bg}" },
              },
            },
          },
        ],
        { collectionName: "Theme" },
      ).tokens,
      "overwrite",
    );
    applyImportPlan(project, plan, "user");
    const variables = Object.values(
      readTokenSet(project).tokens.collections[collectionId]!.variables,
    );
    const bg = variables.find((v) => v.name === "color/bg")!;
    const link = variables.find((v) => v.name === "color/link")!;
    expect(Object.values(link.values)).toEqual([{ alias: bg.id }]);
  });
});
