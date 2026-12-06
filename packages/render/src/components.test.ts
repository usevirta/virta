import { parse } from "parse5";
import { describe, expect, it } from "vitest";
import { componentScriptElement, usedComponentDefinitions } from "./components";
import { composeFrameDocument } from "./compose";
import type { FrameComponentDefinition } from "./components";
import type { ComposeEditorFrameInput } from "./compose";
import type { DefaultTreeAdapterTypes } from "parse5";

type Node = DefaultTreeAdapterTypes.ChildNode | DefaultTreeAdapterTypes.Document;
type Element = DefaultTreeAdapterTypes.Element;

function elements(node: Node, out: Element[] = []): Element[] {
  if ("tagName" in node) out.push(node);
  if ("childNodes" in node) for (const child of node.childNodes) elements(child, out);
  if ("content" in node) elements(node.content as unknown as Node, out);
  return out;
}

const text = (element: Element) =>
  element.childNodes.map((node) => ("value" in node ? node.value : "")).join("");

function definition(
  tag: string,
  template: string,
  patch: Partial<FrameComponentDefinition> = {},
): FrameComponentDefinition {
  return { tag, props: [], slots: [], template, ...patch };
}

const BUTTON = definition("v-button", '<button class="btn"><slot name="label"></slot></button>', {
  props: [{ name: "label", type: "string" }],
  css: ".btn { color: red; }",
});
const ICON = definition("v-icon", "<i></i>");
const CARD = definition("v-card", "<article><v-button></v-button><slot></slot></article>");
const DIALOG = definition("v-dialog", "<dialog><slot></slot></dialog>", {
  slots: [{ name: "", default: "<v-icon></v-icon>" }],
});
const UNUSED = definition("v-unused", "<p></p>");
const ALL = [BUTTON, ICON, CARD, DIALOG, UNUSED];

const tags = (definitions: readonly FrameComponentDefinition[]) => definitions.map((d) => d.tag);

describe("usedComponentDefinitions", () => {
  it("includes only components whose tags appear in the page, transitively", () => {
    expect(tags(usedComponentDefinitions(ALL, ["<main><v-card></v-card></main>"]))).toEqual([
      "v-button",
      "v-card",
    ]);
    expect(tags(usedComponentDefinitions(ALL, ["<v-dialog>Hi</v-dialog>"]))).toEqual([
      "v-icon",
      "v-dialog",
    ]);
    expect(usedComponentDefinitions(ALL, ["<p>No components</p>"])).toEqual([]);
  });

  it("finds tags in any case, and in the page script", () => {
    expect(tags(usedComponentDefinitions(ALL, ["<V-Icon></V-Icon>"]))).toEqual(["v-icon"]);
    expect(
      tags(
        usedComponentDefinitions(ALL, [
          "",
          'document.body.append(document.createElement("v-icon"))',
        ]),
      ),
    ).toEqual(["v-icon"]);
  });

  it("does not match a tag inside a longer name", () => {
    expect(usedComponentDefinitions(ALL, ["<x-v-icon></x-v-icon><v-icon-large>"])).toEqual([]);
  });

  it("stops on components using each other and keeps the first of a tag defined twice", () => {
    const a = definition("v-a", "<v-b></v-b>");
    const b = definition("v-b", "<v-a></v-a>");
    const shadowed = definition("v-a", "<v-unused></v-unused>");
    expect(usedComponentDefinitions([a, b, shadowed, UNUSED], ["<v-a>"])).toEqual([a, b]);
  });
});

describe("componentScriptElement", () => {
  it("is empty when the page uses no component", () => {
    expect(componentScriptElement({ engine: "E", definitions: ALL, pageTexts: ["<p>"] })).toBe("");
  });

  it("runs the engine, then defines the used components with the fields the engine reads", () => {
    const script = componentScriptElement({
      engine: "/* engine */",
      definitions: [{ ...ICON, name: "Icon", id: "c1" } as FrameComponentDefinition],
      pageTexts: ["<v-icon>"],
    });
    expect(script).toBe(
      '<script>/* engine */</script><script>VirtaComponents.define([{"tag":"v-icon","props":[],"slots":[],"template":"<i></i>"}]);</script>',
    );
  });

  it("registers each component js as a setup hook, in its own script, before the definitions", () => {
    const script = componentScriptElement({
      engine: "/* engine */",
      definitions: [
        definition("v-tabs", "<div></div>", { js: 'element.dataset.ready = "yes";' }),
        definition("v-blank", "<p></p>", { js: "  " }),
      ],
      pageTexts: ["<v-tabs></v-tabs><v-blank></v-blank>"],
    });
    expect(script).toBe(
      "<script>/* engine */</script>" +
        '<script>VirtaComponents.setup("v-tabs", function (element, context) {\nelement.dataset.ready = "yes";\n});</script>' +
        '<script>VirtaComponents.define([{"tag":"v-tabs","props":[],"slots":[],"template":"<div></div>"},{"tag":"v-blank","props":[],"slots":[],"template":"<p></p>"}]);</script>',
    );
  });

  it("includes components a used component's js creates", () => {
    const tabs = definition("v-tabs", "<div></div>", {
      js: 'element.append(document.createElement("v-icon"));',
    });
    expect(tags(usedComponentDefinitions([tabs, ICON], ["<v-tabs>"]))).toEqual([
      "v-tabs",
      "v-icon",
    ]);
  });

  it("escapes markup in templates that would close the script", () => {
    const script = componentScriptElement({
      engine: "",
      definitions: [definition("v-x", "</script><script>alert(1)</script>")],
      pageTexts: ["<v-x>"],
    });
    const [, element, ...rest] = elements(parse(script)).filter((e) => e.tagName === "script");
    expect(rest).toEqual([]);
    expect(text(element!)).toContain("alert(1)");
  });

  it("escapes markup in component js that would close its script", () => {
    const script = componentScriptElement({
      engine: "",
      definitions: [definition("v-x", "<p></p>", { js: 'const s = "</script><p>";' })],
      pageTexts: ["<v-x>"],
    });
    const scripts = elements(parse(script)).filter((e) => e.tagName === "script");
    expect(scripts).toHaveLength(3);
    expect(text(scripts[1]!)).toContain("<p>");
  });
});

const editor: ComposeEditorFrameInput = {
  mode: "editor",
  renderOrigin: "https://render.virta.test",
  runtimeVersion: "0123456789abcdef",
  source: {
    html: '<v-button data-vid="a1b2c3d4" label="{{name}}"></v-button>',
    css: ".page { color: blue; }",
    js: "",
    managedCss: "",
  },
  componentDefinitions: ALL,
  componentEngine: "/* engine */",
};

describe("composeFrameDocument · components", () => {
  it("defines the used components in <head>, after Tailwind and before the page sheets", () => {
    const html = composeFrameDocument({ ...editor, tailwindCss: ".p-2 { padding: 8px; }" });
    const head = elements(parse(html)).find((e) => e.tagName === "head");
    const children = head?.childNodes.filter((n): n is Element => "tagName" in n) ?? [];
    const script = children.findIndex((e) => e.tagName === "script" && text(e).includes("define("));
    const page = children.findIndex((e) =>
      e.attrs.some((a) => a.name === "data-virta-sheet" && a.value === "page"),
    );
    const tailwind = children.findIndex((e) =>
      e.attrs.some((a) => a.name === "data-virta-sheet" && a.value === "tailwind"),
    );
    expect(tailwind).toBeGreaterThan(-1);
    expect(script).toBeGreaterThan(tailwind);
    expect(script).toBeLessThan(page);
    expect(text(children[script]!)).toContain('"tag":"v-button"');
    expect(text(children[script]!)).not.toContain("v-card");
  });

  it("applies the dataset to the page, not to component templates, and keeps the snapshot", () => {
    const html = composeFrameDocument({
      ...editor,
      source: { ...editor.source, html: '<v-card data-vid="a1b2c3d4" title="{{name}}"></v-card>' },
      componentDefinitions: [
        definition("v-card", '<h2 class="t">{{title}}</h2>', {
          props: [{ name: "title", type: "string" }],
        }),
      ],
      dataset: { name: "Ada", title: "From the dataset" },
      snapshot: { seed: "snap00000001", deterministic: true, actions: [] },
    });
    expect(html).toContain('title="Ada"');
    expect(html).toContain("{{title}}");
    expect(html).not.toContain("From the dataset");
    expect(html).toMatch(/<html data-virta-snapshot="[^"]*snap00000001/);
  });

  it("composes no component script without the engine or for a page that uses none", () => {
    expect(composeFrameDocument({ ...editor, componentEngine: undefined })).not.toContain(
      "VirtaComponents",
    );
    expect(
      composeFrameDocument({ ...editor, source: { ...editor.source, html: "<p>Plain</p>" } }),
    ).not.toContain("VirtaComponents");
  });
});
