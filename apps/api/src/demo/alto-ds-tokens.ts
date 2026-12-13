import {
  addMode,
  createCollection,
  createVariable,
  createTextStyle,
  createEffectStyle,
  createGridStyle,
  setAlias,
} from "@virta/tokens";
import type { CollectionId, ModeId, ProjectDocAccessor, VarId, VariableScope } from "@virta/schema";

export const palette = {
  fjord: "#152c38",
  midnight: "#122732",
  slate: "#203c47",
  linen: "#f7f5ed",
  snow: "#ffffff",
  spruce: "#245c4c",
  meadow: "#b8e4bf",
  shale: "#50636a",
  mist: "#bdcfd5",
  clay: "#a1351a",
  peach: "#ffb79d",
  coal: "#000000",
  fir: "#003c30",
  rust: "#771700",
  chalk: "#d3dad6",
  moss: "#e1ede1",
};
export const roles = {
  ink: ["fjord", "linen", "coal"],
  paper: ["linen", "midnight", "snow"],
  surface: ["snow", "slate", "snow"],
  pine: ["spruce", "meadow", "fir"],
  muted: ["shale", "mist", "coal"],
  alert: ["clay", "peach", "rust"],
  line: ["chalk", "shale", "coal"],
  wash: ["moss", "slate", "linen"],
} as const;
export const scales = {
  Spacing: {
    space: {
      hair: 2,
      tiny: 4,
      small: 8,
      compact: 12,
      medium: 16,
      large: 24,
      section: 40,
      canvas: 64,
    },
  },
  Radius: { radius: { small: 6, field: 10, panel: 14, round: 18, circle: 999 } },
  Typography: {
    type: { note: 13, control: 15, reading: 18, lead: 22, title: 32, heading: 48, display: 72 },
  },
  Elevation: { depth: { rest: 0, raised: 4, lift: 8, floating: 16 } },
  Motion: { duration: { tap: 120, hover: 180, slide: 300, scene: 420 } },
};
const scopes: Record<keyof typeof scales, VariableScope> = {
  Spacing: "spacing",
  Radius: "radius",
  Typography: "size",
  Elevation: "size",
  Motion: "effect",
};

export function foundations(
  project: ProjectDocAccessor,
  collectionId: CollectionId,
  light: ModeId,
  dark: ModeId,
  existing: {
    ink: VarId;
    paper: VarId;
    surface: VarId;
    pine: VarId;
    gap: VarId;
    inset: VarId;
    card: VarId;
    pill: VarId;
    body: VarId;
    sans: VarId;
    weight: VarId;
    shadow: VarId;
  },
) {
  const contrast = addMode(project, collectionId, "High contrast", "user");
  function collection(name: string) {
    return createCollection(project, { name, modeName: "Base" }, "user");
  }
  const primitives = collection("Color primitives");
  const colors = new Map<string, VarId>();
  for (const [name, value] of Object.entries(palette)) {
    colors.set(
      name,
      createVariable(
        project,
        primitives.collectionId,
        {
          name: "color/" + name,
          type: "color",
          scopes: ["fill", "text", "stroke"],
          values: { [primitives.modeId]: value },
        },
        "user",
      ).id,
    );
  }
  for (const [name, swatches] of Object.entries(roles)) {
    const id = Object.hasOwn(existing, name)
      ? existing[name as keyof typeof existing]
      : createVariable(
          project,
          collectionId,
          { name, type: "color", scopes: name === "line" ? ["stroke"] : ["text", "fill"] },
          "user",
        ).id;
    [light, dark, contrast].forEach((mode, i) =>
      setAlias(project, collectionId, id, mode, colors.get(swatches[i]!)!, "user"),
    );
  }
  const sizes = new Map<string, VarId>();
  for (const group of Object.keys(scales) as (keyof typeof scales)[]) {
    const scale = collection(group);
    for (const [prefix, values] of Object.entries<Record<string, number>>(scales[group])) {
      for (const [key, value] of Object.entries<number>(values)) {
        const name = prefix + "/" + key;
        sizes.set(
          name,
          createVariable(
            project,
            scale.collectionId,
            { name, type: "number", scopes: [scopes[group]], values: { [scale.modeId]: value } },
            "user",
          ).id,
        );
      }
    }
  }
  for (const [role, key] of [
    [existing.gap, "space/large"],
    [existing.inset, "space/medium"],
    [existing.card, "radius/round"],
    [existing.pill, "radius/circle"],
    [existing.body, "type/reading"],
  ] as const)
    for (const mode of [light, dark, contrast])
      setAlias(project, collectionId, role, mode, sizes.get(key)!, "user");
  const serif = createVariable(
    project,
    collectionId,
    {
      name: "type/serif",
      type: "string",
      scopes: ["font-family"],
      values: { [light]: "Georgia", [dark]: "Georgia", [contrast]: "Georgia" },
    },
    "user",
  ).id;
  for (const [name, key, heading, spacing] of [
    ["Display", "display", true, -2.5],
    ["Heading", "heading", true, -1.6],
    ["Title", "title", true, -0.8],
    ["Lead", "lead", false, -0.3],
    ["Control", "control", false, 0],
    ["Note", "note", false, 0],
  ] as const) {
    createTextStyle(
      project,
      {
        name,
        fontFamily: { var: heading ? serif : existing.sans },
        fontSize: { var: sizes.get("type/" + key)! },
        fontWeight: key === "control" ? { var: existing.weight } : 400,
        letterSpacing: spacing,
        lineHeight: heading ? "1.08" : "1.45",
      },
      "user",
    );
  }
  for (const [name, y, blur] of [
    ["Raised", scales.Elevation.depth.raised, 12],
    ["Floating", scales.Elevation.depth.floating, 40],
    ["Inset", 2, 4],
  ] as const)
    createEffectStyle(
      project,
      {
        name,
        effects: [
          {
            type: name === "Inset" ? "inner-shadow" : "drop-shadow",
            x: 0,
            y,
            blur,
            spread: 0,
            color: { var: existing.shadow },
          },
        ],
      },
      "user",
    );
  for (const [name, columns, margin, maxWidth] of [
    ["Tablet", 8, 32, 960],
    ["Mail", 6, 24, 640],
    ["Guide", 12, 40, 1280],
  ] as const)
    createGridStyle(
      project,
      { name, columns, margin, maxWidth, gutter: { var: existing.inset } },
      "user",
    );
  return contrast;
}
