import { ComponentId, ImportId, type Component } from "@virta/schema";
import { describe, expect, it } from "vitest";
import {
  componentCatalog,
  componentCompletionProvider,
  HTML_WINDOW,
  htmlContext,
  parentTag,
  type ComponentCatalog,
} from "./components";
import type * as Monaco from "monaco-editor";

const LANGUAGES = {
  CompletionItemKind: { Class: 5, Property: 9, EnumMember: 16 },
  CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
} as unknown as Pick<
  typeof Monaco.languages,
  "CompletionItemKind" | "CompletionItemInsertTextRule"
>;

const component = (patch: Partial<Component> & Pick<Component, "tag" | "name">): Component => ({
  id: ComponentId.parse(`comp${patch.tag.slice(-8).padStart(8, "0")}`),
  props: [],
  slots: [],
  encapsulation: "light",
  ...patch,
});

const BUTTON = component({
  tag: "app-button",
  name: "Button",
  props: [
    { name: "label", type: "string" },
    { name: "tone", type: "enum", options: ["neutral", "danger"] },
  ],
  variants: [{ name: "size", values: ["sm", "md", "lg"] }],
});
const CARD = component({
  tag: "app-card",
  name: "Card",
  slots: [{ name: "" }, { name: "header" }, { name: "footer" }],
});

const catalog = componentCatalog(
  [{ name: "Project library", components: [BUTTON, CARD] }],
  [{ importId: ImportId.parse("imp000000001"), tag: "ext-badge", importName: "Acme Kit" }],
);

/** Completions at the end of `text`, as Monaco asks for them. */
async function complete(text: string, from: ComponentCatalog | null = catalog) {
  const lines = text.split("\n");
  const position = {
    lineNumber: lines.length,
    column: (lines.at(-1) ?? "").length + 1,
  } as Monaco.Position;
  const model = {
    getOffsetAt: () => text.length,
    getPositionAt: () => ({ lineNumber: 1, column: 1 }),
    getValueInRange: () => text,
  } as unknown as Monaco.editor.ITextModel;
  const provider = componentCompletionProvider(LANGUAGES, () => from);
  const result = await provider.provideCompletionItems(
    model,
    position,
    {} as Monaco.languages.CompletionContext,
    {} as Monaco.CancellationToken,
  );
  return result?.suggestions ?? [];
}

const labels = (items: Monaco.languages.CompletionItem[]) => items.map((item) => item.label);

describe("component completions", () => {
  it("suggests the component tags the project sees, external ones included, by prefix", async () => {
    expect(labels(await complete("<main><"))).toEqual(["app-button", "app-card", "ext-badge"]);
    const items = await complete("<main><app-b");
    expect(items).toMatchObject([
      {
        label: "app-button",
        insertText: "app-button",
        detail: "Project library · Button",
        kind: 5,
        range: { startColumn: 8, endColumn: 13 },
      },
    ]);
    expect(await complete("<ext")).toMatchObject([
      { label: "ext-badge", detail: "Acme Kit · external" },
    ]);
    expect(await complete("<span")).toEqual([]);
  });

  it("suggests the props and variant axes of an instance as attributes, once each", async () => {
    expect(labels(await complete('<app-button size="md" '))).toEqual(["label", "tone"]);
    expect(await complete("<app-button t")).toMatchObject([
      {
        label: "tone",
        insertText: 'tone="$1"',
        insertTextRules: 4,
        detail: "enum: neutral | danger",
        kind: 9,
      },
    ]);
    expect(await complete("<div ")).toEqual([]);
    expect(await complete("<ext-badge ")).toEqual([]);
  });

  it("suggests enum options and variant values inside the attribute value", async () => {
    expect(labels(await complete('<app-button tone="'))).toEqual(["neutral", "danger"]);
    expect(await complete("<app-button size='l")).toMatchObject([
      { label: "lg", insertText: "lg", kind: 16, range: { startColumn: 19, endColumn: 20 } },
    ]);
    expect(await complete('<app-button label="')).toEqual([]);
    expect(await complete('<app-button tone="danger">')).toEqual([]);
  });

  it("suggests the named slots of the instance an element sits in", async () => {
    const inside = '<app-card>\n  <p>Intro</p><br>\n  <h2 class="x" ';
    expect(await complete(inside)).toMatchObject([
      { label: "slot", insertText: 'slot="$1"', detail: "app-card: header | footer" },
    ]);
    expect(labels(await complete(`${inside}slot="`))).toEqual(["header", "footer"]);
    expect(labels(await complete(`${inside}slot="f`))).toEqual(["footer"]);
    expect(await complete('<app-card></app-card><h2 slot="')).toEqual([]);
    expect(await complete("<div><h2 s")).toEqual([]);
  });

  it("returns nothing without a catalog", async () => {
    expect(await complete("<", null)).toEqual([]);
    expect(await complete("<", componentCatalog([]))).toEqual([]);
  });
});

describe("html context", () => {
  it("reads the tag, attribute or value being typed", () => {
    expect(htmlContext("<app-")).toEqual({ kind: "tag", typed: "app-" });
    expect(htmlContext('<app-button tone="a" si')).toEqual({
      kind: "attribute",
      tag: "app-button",
      typed: "si",
      written: ["tone"],
    });
    expect(htmlContext("<app-button title='a > b' tone=\"d")).toEqual({
      kind: "value",
      tag: "app-button",
      attribute: "tone",
      typed: "d",
      quote: '"',
    });
    expect(htmlContext("<p>text")).toBeNull();
    expect(htmlContext("</app-")).toBeNull();
    expect(htmlContext("plain")).toBeNull();
  });

  it("finds the element an opening tag sits in", () => {
    expect(parentTag("<app-card><img src=x><p>a</p><input><h2 ")).toBe("app-card");
    expect(parentTag("<app-card><div><span><b ")).toBe("span");
    expect(parentTag("<app-card></app-card><h2 ")).toBeNull();
    expect(parentTag("<app-card><!-- <div> --><h2 ")).toBe("app-card");
  });

  it("treats < and > inside attribute values, comments and scripts as text", () => {
    expect(parentTag('<app-card title="a <div> b"><h2 ')).toBe("app-card");
    expect(parentTag("<app-card data-x='<span'><p>x</p><h2 ")).toBe("app-card");
    expect(parentTag("<app-card><script>if (a < b) x('<div>')</script><h2 ")).toBe("app-card");
    expect(htmlContext('<app-button title="1 < 2" to')).toEqual({
      kind: "attribute",
      tag: "app-button",
      typed: "to",
      written: ["title"],
    });
    expect(htmlContext('<p title="<app-')).toEqual({
      kind: "value",
      tag: "p",
      attribute: "title",
      typed: "<app-",
      quote: '"',
    });
    expect(htmlContext("<!-- <app-")).toBeNull();
    expect(htmlContext("<script>a <app-")).toBeNull();
  });

  it("reads a bounded window before the cursor", () => {
    const filler = "<p>x</p>".repeat(HTML_WINDOW / 8);
    expect(parentTag(`<app-card>${filler}<h2 `)).toBeNull();
    expect(parentTag(`<app-card>${filler.slice(0, 800)}<h2 `)).toBe("app-card");
    const started = performance.now();
    expect(htmlContext(`${"<div a='1'>".repeat(200_000)}<app-`)).toEqual({
      kind: "tag",
      typed: "app-",
    });
    expect(performance.now() - started).toBeLessThan(500);
  });
});
