import { compileComponents, deriveVid, expandHtml } from "@virta/components";
import { detach } from "@virta/render/html-ops";
import { describe, expect, it } from "vitest";
import { instanceExpander, resolveInstance, slotContents, templateVids } from "./instance-model";
import type { FrameComponentDefinition } from "@virta/render/components";

const CARD: FrameComponentDefinition = {
  tag: "v-card",
  props: [{ name: "title", type: "string", default: "Card" }],
  variants: [{ name: "tone", values: ["plain", "accent"] }],
  slots: [{ name: "" }, { name: "foot" }],
  template:
    '<h3 class="card__title" data-vid="t0000001">{{title}}</h3>' +
    '<div class="card__body tone-{{tone}}" data-vid="t0000002"><slot></slot></div>' +
    '<footer data-vid="t0000003"><slot name="foot"><span>none</span></slot></footer>',
};

const BADGE: FrameComponentDefinition = {
  tag: "v-badge",
  props: [],
  slots: [{ name: "" }],
  template: '<b data-vid="b0000001"><slot></slot></b>',
};

const PAGE =
  '<main data-vid="main0001"><v-card data-vid="host0001" title="Hello" tone="accent">' +
  '<p data-vid="slot0001">Body</p><em slot="foot" data-vid="slot0002">Foot</em></v-card>' +
  '<v-badge data-vid="host0002">New</v-badge></main>';

const withoutVids = (html: string) => html.replace(/ data-vid="[^"]*"/g, "");

describe("instance model", () => {
  it("lists the vids of a template", () => {
    expect(templateVids(CARD.template)).toEqual(["t0000001", "t0000002", "t0000003"]);
  });

  it("resolves a host, an expanded element and a page element", () => {
    const defs = [CARD, BADGE];
    expect(resolveInstance(PAGE, defs, "host0001")).toEqual({
      hostVid: "host0001",
      tag: "v-card",
      templateVid: null,
    });
    expect(resolveInstance(PAGE, defs, deriveVid("host0002", "b0000001"))).toEqual({
      hostVid: "host0002",
      tag: "v-badge",
      templateVid: "b0000001",
    });
    // Slotted children are page elements.
    expect(resolveInstance(PAGE, defs, "slot0001")).toBeNull();
    expect(resolveInstance(PAGE, defs, "main0001")).toBeNull();
    expect(resolveInstance(PAGE, defs, "zzzzzzzz")).toBeNull();
  });

  it("reads what each slot shows", () => {
    expect(slotContents(PAGE, "host0001", ["", "foot"])).toEqual([
      { name: "", kind: "text", vid: "slot0001", text: "Body" },
      { name: "foot", kind: "text", vid: "slot0002", text: "Foot" },
    ]);
    expect(slotContents(PAGE, "host0002", [""])).toEqual([
      { name: "", kind: "hostText", text: "New" },
    ]);
    expect(slotContents('<v-card data-vid="host0003"></v-card>', "host0003", ["foot"])).toEqual([
      { name: "foot", kind: "empty" },
    ]);
  });

  it("detaches into the light DOM expansion with the slots filled", () => {
    const { components } = compileComponents([CARD, BADGE]);
    const instance = PAGE.slice(PAGE.indexOf("<v-card"), PAGE.indexOf("<v-badge"));
    const expanded = expandHtml(instance, components, { markers: false }).html;
    const inner = expanded.replace(/^<v-card[^>]*>/, "").replace(/<\/v-card>$/, "");
    const result = detach(PAGE, "host0001", instanceExpander([CARD, BADGE]));
    const open = '<main data-vid="main0001"><div data-vid="host0001">';
    expect(result.html.startsWith(open)).toBe(true);
    const body = result.html.slice(open.length, result.html.indexOf("</div><v-badge"));
    expect(body).toBe(inner);
    expect(withoutVids(body)).toBe(
      '<h3 class="card__title">Hello</h3><div class="card__body tone-accent"><p>Body</p></div>' +
        '<footer><em slot="foot">Foot</em></footer>',
    );
    // The props are gone from the outer element; the badge instance is untouched.
    expect(result.html).toContain('<v-badge data-vid="host0002">New</v-badge>');
  });
});
