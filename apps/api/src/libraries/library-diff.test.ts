import {
  ComponentId,
  createComponent,
  createProjectDoc,
  newId,
  projectDoc,
  updateComponentMeta,
  type ComponentSource,
} from "@virta/schema";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DEFAULT_PROJECT_SETTINGS } from "../projects/projects.service";
import { diffLibrary, libraryState } from "./library-diff";

const draft = () =>
  createProjectDoc({ settings: DEFAULT_PROJECT_SETTINGS, libraryPrefix: "acme" }, "system");

const add = (doc: Y.Doc, tag: string, name: string) => {
  const id = ComponentId.parse(newId<"ComponentId">());
  const result = createComponent(
    projectDoc(doc),
    { id, tag, name, slots: [{ name: "" }] },
    {},
    "system",
  );
  expect(result.ok).toBe(true);
  return id;
};

const copy = (doc: Y.Doc) => {
  const next = new Y.Doc();
  Y.applyUpdate(next, Y.encodeStateAsUpdate(doc));
  return next;
};

const setTextStyle = (doc: Y.Doc, id: string, style: Record<string, unknown>) => {
  const tokens = doc.getMap("tokens");
  let styles = tokens.get("textStyles");
  if (!(styles instanceof Y.Map)) {
    styles = new Y.Map();
    tokens.set("textStyles", styles);
  }
  const entry = new Y.Map();
  for (const [key, value] of Object.entries(style)) entry.set(key, value);
  (styles as Y.Map<unknown>).set(id, entry);
};

const empty = new Map<string, ComponentSource>();

describe("diffLibrary", () => {
  it("lists every component and token as added before the first version", () => {
    const doc = draft();
    add(doc, "acme-button", "Button");
    setTextStyle(doc, "s1", { id: "s1", name: "Body" });
    expect(diffLibrary(null, libraryState(doc, empty))).toEqual([
      expect.objectContaining({
        kind: "component",
        change: "added",
        tag: "acme-button",
        name: "Button",
      }),
      expect.objectContaining({ kind: "token", change: "added", type: "textStyle", name: "Body" }),
    ]);
  });

  it("lists added, changed and removed components, and source edits as changes", () => {
    const published = draft();
    const button = add(published, "acme-button", "Button");
    const card = add(published, "acme-card", "Card");
    const badge = add(published, "acme-badge", "Badge");
    const sources = new Map<string, ComponentSource>([
      [button, { template: "<button></button>", css: "", js: "" }],
      [card, { template: "<div></div>", css: "", js: "" }],
    ]);
    const before = libraryState(published, sources);

    const next = copy(published);
    updateComponentMeta(projectDoc(next), button, { name: "Primary button" }, "system");
    (next.getMap("library").get("components") as Y.Map<unknown>).delete(badge);
    add(next, "acme-input", "Input");
    const after = libraryState(
      next,
      new Map([
        [button, sources.get(button)!],
        [card, { template: "<div></div>", css: ":host { display: block; }", js: "" }],
      ]),
    );

    expect(diffLibrary(before, after).map((c) => [c.change, c.name])).toEqual([
      ["added", "Input"],
      ["changed", "Card"],
      ["changed", "Primary button"],
      ["removed", "Badge"],
    ]);
  });

  it("finds nothing when only the order of stored keys differs", () => {
    const doc = draft();
    const id = add(doc, "acme-button", "Button");
    setTextStyle(doc, "s1", { id: "s1", name: "Body", size: 16 });
    const before = libraryState(doc, new Map([[id, { template: "<b></b>", css: "", js: "" }]]));
    const other = copy(doc);
    setTextStyle(other, "s1", { size: 16, name: "Body", id: "s1" });
    const after = libraryState(other, new Map([[id, { template: "<b></b>", css: "", js: "" }]]));
    expect(diffLibrary(before, after)).toEqual([]);
  });

  it("reports token changes and removals", () => {
    const doc = draft();
    setTextStyle(doc, "s1", { id: "s1", name: "Body", size: 16 });
    setTextStyle(doc, "s2", { id: "s2", name: "Caption", size: 12 });
    const before = libraryState(doc, empty);
    const next = copy(doc);
    setTextStyle(next, "s1", { id: "s1", name: "Body", size: 17 });
    (next.getMap("tokens").get("textStyles") as Y.Map<unknown>).delete("s2");
    expect(
      diffLibrary(before, libraryState(next, empty)).map((c) => [c.kind, c.change, c.name]),
    ).toEqual([
      ["token", "changed", "Body"],
      ["token", "removed", "Caption"],
    ]);
  });
});
