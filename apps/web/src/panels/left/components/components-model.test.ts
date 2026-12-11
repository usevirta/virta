import { ComponentId, type Component } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { groupComponents, newComponentTag, type PanelLibrary } from "./components-model";

let next = 0;
const component = (tag: string, name: string, category?: string, description?: string) =>
  ({
    id: ComponentId.parse(`comp${String((next += 1)).padStart(8, "0")}`),
    tag,
    name,
    ...(category === undefined ? {} : { category }),
    ...(description === undefined ? {} : { description }),
    props: [],
    slots: [],
    variants: [],
    encapsulation: "light",
  }) satisfies Component;

const PROJECT: PanelLibrary = {
  id: "project",
  name: "Checkout local",
  scope: "project",
  components: [
    component("app-ship", "Shipping option", "Checkout"),
    component("app-summary", "Order summary", "Checkout", "Totals of the cart"),
    component("app-rule", "Rule"),
  ],
};
const LINKED: PanelLibrary = {
  id: "acme",
  name: "Acme UI",
  scope: "linked",
  components: [
    component("acme-button", "Button", "Actions"),
    component("acme-badge", "Badge", "Display"),
  ],
};

const names = (groups: ReturnType<typeof groupComponents>) =>
  groups.map((group) => [
    group.library.name,
    group.categories.map((entry) => [entry.category, entry.components.map((c) => c.name)]),
  ]);

describe("components panel model", () => {
  it("groups by library then category, uncategorized last, components by name", () => {
    expect(names(groupComponents([PROJECT, LINKED], ""))).toEqual([
      [
        "Checkout local",
        [
          ["Checkout", ["Order summary", "Shipping option"]],
          [null, ["Rule"]],
        ],
      ],
      [
        "Acme UI",
        [
          ["Actions", ["Button"]],
          ["Display", ["Badge"]],
        ],
      ],
    ]);
  });

  it("searches name, tag, category and description across libraries", () => {
    expect(names(groupComponents([PROJECT, LINKED], "b"))).toEqual([
      [
        "Acme UI",
        [
          ["Actions", ["Button"]],
          ["Display", ["Badge"]],
        ],
      ],
    ]);
    expect(names(groupComponents([PROJECT, LINKED], "CHECKOUT totals"))).toEqual([
      ["Checkout local", [["Checkout", ["Order summary"]]]],
    ]);
    expect(names(groupComponents([PROJECT, LINKED], "acme-bu"))).toEqual([
      ["Acme UI", [["Actions", ["Button"]]]],
    ]);
    expect(groupComponents([PROJECT, LINKED], "nothing")).toEqual([]);
    expect(names(groupComponents([{ ...LINKED, components: [] }], ""))).toEqual([["Acme UI", []]]);
  });

  it("names a new component after the first free tag", () => {
    expect(newComponentTag("app", new Set())).toBe("app-component");
    expect(newComponentTag("app", new Set(["app-component", "app-component-2"]))).toBe(
      "app-component-3",
    );
  });
});
