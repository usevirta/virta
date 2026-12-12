import { breakpointMedia } from "@virta/render/managed-css";
import {
  breakpointVariant,
  readTailwindDeclarations,
  tailwindTheme,
  type TailwindTheme,
} from "@virta/render/tailwind-classes";
import {
  readTailwindImportCss,
  readVisualEditorSettings,
  sameVisualEditorSettings,
  type BreakpointSettings,
} from "@virta/schema/ops";
import { useMemo } from "react";
import { useYValue } from "../../collab/useYValue";
import type { ProjectDocAccessor } from "@virta/schema";

export type TailwindState = {
  /** The project imports Tailwind: its utility classes style elements. */
  imported: boolean;
  /** Visual edits are written as utility classes (project setting, with the import). */
  writeTailwind: boolean;
  theme: TailwindTheme;
};

/** The project's Tailwind state, from its settings and import (M2-12). */
export function useTailwindState(project: ProjectDocAccessor | null): TailwindState {
  const visualEditor = useYValue(
    project?.meta.y ?? null,
    () => (project ? readVisualEditorSettings(project) : null),
    (a, b) => (a === null || b === null ? a === b : sameVisualEditorSettings(a, b)),
  );
  // A Tailwind import added or removed changes the mode too.
  const imported =
    useYValue(project?.imports.y ?? null, () =>
      project ? readVisualEditorSettings(project).tailwindImport : false,
    ) ?? false;
  const themeCss = useYValue(project?.imports.y ?? null, () =>
    project ? readTailwindImportCss(project) : "",
  );
  const theme = useMemo(() => tailwindTheme(themeCss ?? ""), [themeCss]);
  return { imported, writeTailwind: (visualEditor?.writeTailwind ?? false) && imported, theme };
}

/**
 * The managed declarations of an element with those of its Tailwind utility classes for the
 * breakpoint on top; the managed ones alone when there are none or they cannot be read.
 */
export function withTailwindDeclarations(
  managed: Readonly<Record<string, string>>,
  classAttr: string,
  breakpointId: string,
  settings: BreakpointSettings,
  theme: TailwindTheme,
): Readonly<Record<string, string>> {
  try {
    const variant = breakpointVariant(breakpointMedia(breakpointId, settings));
    const classes = readTailwindDeclarations(classAttr, variant, theme);
    return Object.keys(classes).length === 0 ? managed : { ...managed, ...classes };
  } catch {
    return managed;
  }
}
