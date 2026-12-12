import { createCollection, createVariable, readTokenSet, setScopes, setValue } from "@virta/tokens";
import { describe, expect, it } from "vitest";
import { tokenFixture } from "../../../features/tokens/test-fixture";
import { tokenCompletionProvider, typedProperty } from "./tokens";
import type * as Monaco from "monaco-editor";

const KINDS = { CompletionItemKind: { Color: 19, Variable: 4 } } as unknown as Pick<
  typeof Monaco.languages,
  "CompletionItemKind"
>;

function tokens() {
  const { project } = tokenFixture();
  const { collectionId, modeId } = createCollection(project, { name: "Brand" }, "system");
  const primary = createVariable(
    project,
    collectionId,
    { name: "color/brand/primary", type: "color" },
    "system",
  );
  setValue(project, collectionId, primary.id, modeId, "#8C78FF", "system");
  const gap = createVariable(project, collectionId, { name: "gap/md", type: "number" }, "system");
  setValue(project, collectionId, gap.id, modeId, 12, "system");
  setScopes(project, collectionId, gap.id, ["gap"], "system");
  return readTokenSet(project).tokens;
}

/** Completions at the end of `line`, as Monaco asks for them. */
async function complete(line: string) {
  const set = tokens();
  const provider = tokenCompletionProvider(KINDS, () => set);
  const model = { getLineContent: () => line } as unknown as Monaco.editor.ITextModel;
  const position = { lineNumber: 1, column: line.length + 1 } as Monaco.Position;
  const result = await provider.provideCompletionItems(
    model,
    position,
    {} as Monaco.languages.CompletionContext,
    {} as Monaco.CancellationToken,
  );
  return result?.suggestions ?? [];
}

describe("token completions", () => {
  it("reads the custom property being typed", () => {
    expect(typedProperty("  color: var(--co")).toBe("--co");
    expect(typedProperty("--")).toBe("--");
    expect(typedProperty("  color: red")).toBeNull();
    expect(typedProperty("a--b")).toBeNull();
  });

  it("suggests --color-brand-primary for var(--co, with its value", async () => {
    const suggestions = await complete("  color: var(--co");
    const primary = suggestions.find(
      (item) => typeof item.label === "object" && item.label.label === "--color-brand-primary",
    );
    expect(primary).toMatchObject({
      insertText: "--color-brand-primary",
      label: { description: "#8C78FF" },
      kind: 19,
      detail: "color/brand/primary",
      range: { startColumn: 14, endColumn: 18 },
    });
    expect(suggestions.every((item) => item.insertText.startsWith("--co"))).toBe(true);
  });

  it("shows lengths in px and nothing outside a custom property", async () => {
    expect(await complete("  gap: var(--gap")).toEqual([
      expect.objectContaining({
        insertText: "--gap-md",
        label: { label: "--gap-md", description: "12px" },
      }),
    ]);
    expect(await complete("  gap: 4")).toEqual([]);
  });
});
