import { describe, expect, it } from "vitest";
import { ImportId } from "../index";
import { emptyProject, testUndo } from "./node-test-utils";
import {
  readTailwindImportCss,
  readVisualEditorSettings,
  setWriteTailwind,
} from "./visual-editor-ops";

const TAILWIND = ImportId.parse("imp000000002");

describe("visual editor settings", () => {
  it("writes Tailwind only with the setting on and a Tailwind import", () => {
    const project = emptyProject();
    expect(readVisualEditorSettings(project)).toEqual({
      writeTailwind: false,
      tailwindImport: false,
      writesTailwind: false,
    });
    setWriteTailwind(project, true);
    expect(readVisualEditorSettings(project).writesTailwind).toBe(false);
    project.imports.set(
      TAILWIND,
      { kind: "tailwind", version: "4.1.0", css: '@import "tailwindcss";' },
      "user",
    );
    expect(readVisualEditorSettings(project)).toEqual({
      writeTailwind: true,
      tailwindImport: true,
      writesTailwind: true,
    });
    expect(readTailwindImportCss(project)).toBe('@import "tailwindcss";');
  });

  it("stores the setting as one undo step", () => {
    const project = emptyProject();
    const undo = testUndo(project);
    expect(setWriteTailwind(project, true)).toBe(true);
    expect(readVisualEditorSettings(project).writeTailwind).toBe(true);
    undo.undo();
    expect(readVisualEditorSettings(project).writeTailwind).toBe(false);
    undo.destroy();
  });
});
