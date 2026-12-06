import {
  createProjectDoc,
  projectDoc,
  type CollectionId,
  type ModeId,
  type ProjectDocAccessor,
  type VarId,
} from "@virta/schema";
import { addMode, createCollection, createVariable, setAlias, setValue } from "@virta/tokens";

export type TokenFixture = {
  project: ProjectDocAccessor;
  primitives: CollectionId;
  theme: CollectionId;
  light: ModeId;
  dark: ModeId;
  ids: Record<string, VarId>;
};

/** A project with a primitives collection, a Light/Dark theme collection that aliases it, and a settings one. */
export function tokenFixture(): TokenFixture {
  const doc = createProjectDoc(
    {
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
      libraryPrefix: "app",
    },
    "system",
  );
  const project = projectDoc(doc);
  const ids: Record<string, VarId> = {};
  const add = (
    collection: CollectionId,
    name: string,
    type: "color" | "number" | "string" | "boolean",
  ) => {
    const created = createVariable(project, collection, { name, type }, "system");
    ids[name] = created.id;
    return created;
  };

  const primitives = createCollection(project, { name: "Primitives", modeName: "Value" }, "system");
  const valueMode = primitives.modeId;
  const seed = (
    name: string,
    type: "color" | "number" | "string" | "boolean",
    value: string | number | boolean,
  ) => {
    const created = add(primitives.collectionId, name, type);
    setValue(project, primitives.collectionId, created.id, valueMode, value, "system");
  };
  seed("color/brand/500", "color", "#8C78FF");
  seed("color/brand/600", "color", "#7461E6");
  seed("color/gray/50", "color", "#F6F5F2");
  seed("color/gray/900", "color", "#1B1A22");
  seed("spacing/sm", "number", 8);
  seed("spacing/md", "number", 16);
  seed("font/heading", "string", "Instrument Serif");

  const theme = createCollection(project, { name: "Theme", modeName: "Light" }, "system");
  const dark = addMode(project, theme.collectionId, "Dark", "system");
  const themed = (name: string, light: string, darkValue: string) => {
    const created = add(theme.collectionId, name, "color");
    setValue(project, theme.collectionId, created.id, theme.modeId, light, "system");
    setValue(project, theme.collectionId, created.id, dark, darkValue, "system");
    return created;
  };
  themed("color/bg/page", "#FFFFFF", "#1B1A22");
  themed("color/bg/card", "#F6F5F2", "#24232C");
  themed("color/text/primary", "#1B1A22", "#F6F5F2");
  const accent = themed("color/brand/primary", "#8C78FF", "#8C78FF");
  setAlias(project, theme.collectionId, accent.id, theme.modeId, ids["color/brand/500"]!, "system");
  setAlias(project, theme.collectionId, accent.id, dark, ids["color/brand/600"]!, "system");

  const settings = createCollection(project, { name: "Settings", modeName: "Default" }, "system");
  const flag = add(settings.collectionId, "feature/animations", "boolean");
  setValue(project, settings.collectionId, flag.id, settings.modeId, true, "system");

  return {
    project,
    primitives: primitives.collectionId,
    theme: theme.collectionId,
    light: theme.modeId,
    dark,
    ids,
  };
}
