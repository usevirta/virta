import { z } from "zod";
import { ExternalImport, transact, type DocOrigin, type ProjectDocAccessor } from "../index";

/*
 * How the visual editor writes styles (02 · ProjectSettings.visualEditor, 04 · Visual editor):
 * managed CSS rules, or Tailwind utility classes when the project imports Tailwind and the
 * setting is on. Without a Tailwind import the setting has no effect and is not offered.
 */

export type VisualEditorSettings = {
  /** The stored setting. */
  writeTailwind: boolean;
  /** The project has a Tailwind import (imports of kind `tailwind`). */
  tailwindImport: boolean;
  /** What the visual editor does: Tailwind classes only when both hold. */
  writesTailwind: boolean;
};

const Stored = z.object({ visualEditor: z.object({ writeTailwind: z.boolean() }) });

export function hasTailwindImport(project: ProjectDocAccessor): boolean {
  return Object.values(project.imports.toJSON()).some((entry) => {
    const parsed = ExternalImport.safeParse(entry).data;
    return parsed?.kind === "tailwind" && parsed.enabled !== false;
  });
}

/** The CSS of the project's Tailwind imports (their `@theme` names the utilities), in key order. */
export function readTailwindImportCss(project: ProjectDocAccessor, additionalCss?: string): string {
  return Object.entries(project.imports.toJSON())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([, entry]) => {
      const parsed = ExternalImport.safeParse(entry).data;
      return parsed?.kind === "tailwind" && parsed.enabled !== false ? [parsed.css] : [];
    })
    .concat(additionalCss === undefined ? [] : [additionalCss])
    .join("\n");
}

export function readVisualEditorSettings(project: ProjectDocAccessor): VisualEditorSettings {
  const writeTailwind =
    Stored.safeParse(project.meta.get("settings")).data?.visualEditor.writeTailwind ?? false;
  const tailwindImport = hasTailwindImport(project);
  return { writeTailwind, tailwindImport, writesTailwind: writeTailwind && tailwindImport };
}

export function sameVisualEditorSettings(a: VisualEditorSettings, b: VisualEditorSettings) {
  return (
    a.writeTailwind === b.writeTailwind &&
    a.tailwindImport === b.tailwindImport &&
    a.writesTailwind === b.writesTailwind
  );
}

/** Stores the setting as one undoable step; false without writing when the project has none. */
export function setWriteTailwind(
  project: ProjectDocAccessor,
  value: boolean,
  origin: DocOrigin = "user",
): boolean {
  const settings = project.meta.object("settings");
  if (!settings) return false;
  transact(project.doc, origin, () => {
    settings.set("visualEditor", { writeTailwind: value }, origin);
  });
  return true;
}
