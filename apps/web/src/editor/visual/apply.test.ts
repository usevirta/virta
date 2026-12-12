import { deriveVid } from "@virta/components";
import { locate } from "@virta/render/html-ops";
import { readDeclarations } from "@virta/render/managed-css";
import {
  componentSourceDoc,
  createComponentSourceDoc,
  createPageSourceDoc,
  pageSourceDoc,
} from "@virta/schema";
import { describe, expect, it } from "vitest";
import { sourceUndo } from "../code/source-undo";
import { applyVisualEdit, masterSource, withManagedClasses, type VisualTarget } from "./apply";

const BREAKPOINTS = {
  breakpoints: [
    { id: "desktop", width: 1280 },
    { id: "mobile", width: 390 },
  ],
  defaultBreakpointId: "desktop",
};

const HTML = '<main data-vid="a1b2c3d4"><h1 class="title" data-vid="b2c3d4e5">Hello</h1></main>';

function setup(patch: Partial<VisualTarget> = {}, managedCss = "") {
  const doc = createPageSourceDoc({ html: HTML, managedCss }, "system");
  const source = pageSourceDoc(doc);
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  const target: VisualTarget = {
    source,
    vid: "b2c3d4e5",
    breakpointId: "desktop",
    breakpoints: BREAKPOINTS,
    canWrite: true,
    ...patch,
  };
  return { doc, source, target, updates };
}

describe("applyVisualEdit", () => {
  it("writes nothing without the lock", () => {
    const { source, target, updates } = setup({ canWrite: false });
    const edits = [
      { type: "style", decls: { color: "red" } },
      { type: "text", text: "Bye" },
      { type: "attribute", name: "title", value: "x" },
    ] as const;
    for (const edit of edits) {
      expect(applyVisualEdit(target, edit)).toEqual({ status: "locked" });
    }
    expect(updates).toEqual([]);
    expect(source.get("html")).toBe(HTML);
    expect(source.get("managedCss")).toBe("");
  });

  it("writes base declarations and the managed class in one transaction", () => {
    const { source, target, updates } = setup();
    const result = applyVisualEdit(target, { type: "style", decls: { padding: "16px" } });
    expect(result).toEqual({ status: "applied" });
    expect(updates).toHaveLength(1);
    expect(source.get("managedCss")).toBe(".virta-b2c3d4e5 {\n  padding: 16px;\n}\n");
    expect(source.get("html")).toContain('class="title virta-b2c3d4e5"');
  });

  it("writes a narrower breakpoint into its media block", () => {
    const { source, target } = setup({ breakpointId: "mobile" });
    applyVisualEdit(target, { type: "style", decls: { "font-size": "14px" } });
    expect(source.get("managedCss")).toContain("@media (max-width: 390px)");
    expect(source.get("managedCss")).toContain("font-size: 14px;");
  });

  it("removes declarations without adding the class", () => {
    const css = ".virta-b2c3d4e5 {\n  padding: 16px;\n  color: red;\n}\n";
    const { source, target } = setup({}, css);
    const result = applyVisualEdit(target, { type: "style", decls: { color: null } });
    expect(result).toEqual({ status: "applied" });
    expect(source.get("managedCss")).toBe(".virta-b2c3d4e5 {\n  padding: 16px;\n}\n");
    expect(source.get("html")).toBe(HTML);
  });

  it("reports an edit the source already holds as unchanged", () => {
    const { target, updates } = setup();
    applyVisualEdit(target, { type: "style", decls: { padding: "16px" } });
    const result = applyVisualEdit(target, { type: "style", decls: { padding: "16px" } });
    expect(result).toEqual({ status: "unchanged" });
    expect(updates).toHaveLength(1);
  });

  it("routes text and attribute edits to html", () => {
    const { source, target } = setup();
    expect(applyVisualEdit(target, { type: "text", text: "Pricing & plans" })).toEqual({
      status: "applied",
    });
    applyVisualEdit(target, { type: "attribute", name: "title", value: "Main" });
    expect(source.get("html")).toBe(
      '<main data-vid="a1b2c3d4"><h1 class="title" data-vid="b2c3d4e5" title="Main">' +
        "Pricing &amp; plans</h1></main>",
    );
    applyVisualEdit(target, { type: "attribute", name: "title", value: null });
    expect(source.get("html")).not.toContain("title=");
  });

  it("keeps the managed class whatever class attribute is written", () => {
    const html = '<h1 class="title virta-b2c3d4e5" data-vid="b2c3d4e5">Hello</h1>';
    const { source, target } = setup();
    source.text("html").delete(0, source.get("html").length);
    source.text("html").insert(0, html);
    applyVisualEdit(target, { type: "attribute", name: "CLASS", value: "x virta-zzzzzzzz" });
    expect(source.get("html")).toContain('class="x virta-b2c3d4e5"');
    applyVisualEdit(target, { type: "attribute", name: "class", value: null });
    expect(source.get("html")).toContain('class="virta-b2c3d4e5"');
    expect(withManagedClasses("a  b", "")).toBe("a b");
    expect(withManagedClasses("", "")).toBeNull();
  });

  it("refuses a text edit on an element with child elements", () => {
    const { source, target, updates } = setup();
    expect(applyVisualEdit({ ...target, vid: "a1b2c3d4" }, { type: "text", text: "x" })).toEqual({
      status: "rejected",
      code: "invalid-target",
    });
    expect(updates).toEqual([]);
    expect(source.get("html")).toBe(HTML);
  });

  it("rejects invalid edits and writes nothing", () => {
    const { source, target, updates } = setup();
    expect(applyVisualEdit(target, { type: "style", decls: { color: "red; x: y" } })).toEqual({
      status: "rejected",
      code: "invalid-value",
    });
    expect(
      applyVisualEdit(target, { type: "attribute", name: "data-vid", value: "zzzzzzzz" }),
    ).toEqual({ status: "rejected", code: "invalid-argument" });
    expect(
      applyVisualEdit({ ...target, vid: "ffffffff" }, { type: "style", decls: { color: "red" } }),
    ).toEqual({ status: "rejected", code: "unknown-vid" });
    expect(updates).toEqual([]);
    expect(source.get("managedCss")).toBe("");
  });

  it("makes one step of the app's source undo of a style edit, from either text", () => {
    const { doc, source, target } = setup();
    const html = sourceUndo(source.text("html"));
    expect(sourceUndo(source.text("managedCss"))).toBe(html);
    expect(sourceUndo(source.text("css"))).not.toBe(html);
    applyVisualEdit(target, { type: "style", decls: { padding: "16px" } });
    expect(source.get("html")).toContain("virta-b2c3d4e5");
    expect(html.undo()).toBe(true);
    expect(source.get("html")).toBe(HTML);
    expect(source.get("managedCss")).toBe("");
    expect(html.undo()).toBe(false);
    expect(sourceUndo(source.text("managedCss")).redo()).toBe(true);
    expect(source.get("html")).toContain("virta-b2c3d4e5");
    expect(source.get("managedCss")).toContain("padding: 16px;");
    doc.destroy();
  });

  describe("structure", () => {
    const LIST =
      '<ul data-vid="u1u1u1u1"><li data-vid="l1l1l1l1">One</li><li data-vid="l2l2l2l2">Two</li>' +
      '<li data-vid="l3l3l3l3">Three</li></ul>';
    const order = (html: string) => [...html.matchAll(/<li data-vid="(\w+)"/g)].map((m) => m[1]);

    function list(vid = "l1l1l1l1", canWrite = true) {
      const doc = createPageSourceDoc({ html: LIST, managedCss: "" }, "system");
      const source = pageSourceDoc(doc);
      const updates: Uint8Array[] = [];
      doc.on("update", (update: Uint8Array) => updates.push(update));
      const target: VisualTarget = {
        source,
        vid,
        breakpointId: "desktop",
        breakpoints: BREAKPOINTS,
        canWrite,
      };
      return { source, target, updates };
    }

    it("inserts into an element, or after it when it cannot take the markup", () => {
      const { source, target } = list("l2l2l2l2");
      const result = applyVisualEdit(target, {
        type: "insertInto",
        markup: "<app-tag>x</app-tag>",
      });
      const created = result.status === "applied" ? result.created![0]! : "";
      expect(source.get("html")).toContain(`>Two<app-tag data-vid="${created}">x</app-tag></li>`);
      // A list takes only items: the instance goes after the list.
      expect(
        applyVisualEdit(
          { ...target, vid: "u1u1u1u1" },
          { type: "insertInto", markup: "<app-tag>y</app-tag>" },
        ),
      ).toMatchObject({ status: "applied" });
      expect(source.get("html")).toMatch(/<\/ul>\s*<app-tag data-vid="\w+">y<\/app-tag>$/);
      const image = createPageSourceDoc(
        { html: '<img data-vid="im1im1im" src="">', managedCss: "" },
        "system",
      );
      const img = pageSourceDoc(image);
      applyVisualEdit(
        { ...target, source: img, vid: "im1im1im" },
        { type: "insertInto", markup: "<app-tag></app-tag>" },
      );
      expect(img.get("html")).toMatch(
        /^<img data-vid="im1im1im" src="">\s*<app-tag data-vid="\w+"><\/app-tag>$/,
      );
    });

    it("moves among siblings and to an index, keeping every vid", () => {
      const { source, target } = list();
      expect(applyVisualEdit(target, { type: "move", direction: "down" })).toEqual({
        status: "applied",
      });
      expect(order(source.get("html"))).toEqual(["l2l2l2l2", "l1l1l1l1", "l3l3l3l3"]);
      applyVisualEdit(target, { type: "moveTo", parent: "u1u1u1u1", index: 2 });
      expect(order(source.get("html"))).toEqual(["l2l2l2l2", "l3l3l3l3", "l1l1l1l1"]);
      expect(applyVisualEdit(target, { type: "move", direction: "down" })).toEqual({
        status: "unchanged",
      });
      applyVisualEdit(target, { type: "move", direction: "up" });
      expect(order(source.get("html"))).toEqual(["l2l2l2l2", "l1l1l1l1", "l3l3l3l3"]);
      expect(source.get("html")).toContain(">One</li>");
    });

    it("reports the elements it creates: insert after, duplicate, wrap", () => {
      const { source, target } = list("l2l2l2l2");
      const inserted = applyVisualEdit(target, { type: "insert", markup: "<li>New</li>" });
      expect(inserted).toEqual({ status: "applied", created: [expect.any(String)] });
      const newVid = inserted.status === "applied" ? inserted.created![0]! : "";
      expect(order(source.get("html"))).toEqual(["l1l1l1l1", "l2l2l2l2", newVid, "l3l3l3l3"]);

      const copy = applyVisualEdit(target, { type: "duplicate" });
      expect(copy).toEqual({ status: "applied", created: [expect.any(String)] });
      expect(source.get("html")).toContain(">Two</li><li data-vid=");
      expect(source.get("html").match(/>Two</g)).toHaveLength(2);

      const wrapped = applyVisualEdit({ ...target, vid: "u1u1u1u1" }, { type: "wrap", tag: "div" });
      expect(wrapped).toEqual({ status: "applied", created: [expect.any(String)] });
      const wrapper = wrapped.status === "applied" ? wrapped.created![0]! : "";
      expect(
        source.get("html").startsWith(`<div data-vid="${wrapper}"><ul data-vid="u1u1u1u1">`),
      ).toBe(true);
    });

    it("removes the element with its content in one undo step", () => {
      const { source, target, updates } = list("l2l2l2l2");
      const history = sourceUndo(source.text("html"));
      expect(applyVisualEdit(target, { type: "remove" })).toEqual({ status: "applied" });
      expect(updates).toHaveLength(1);
      expect(order(source.get("html"))).toEqual(["l1l1l1l1", "l3l3l3l3"]);
      expect(history.undo()).toBe(true);
      expect(source.get("html")).toBe(LIST);
    });

    it("writes nothing without the lock and rejects what cannot be written", () => {
      const { source, target, updates } = list("l1l1l1l1", false);
      for (const edit of [
        { type: "remove" },
        { type: "duplicate" },
        { type: "move", direction: "down" },
        { type: "insert", markup: "<li>x</li>" },
      ] as const) {
        expect(applyVisualEdit(target, edit)).toEqual({ status: "locked" });
      }
      const writable = { ...target, canWrite: true };
      expect(applyVisualEdit(writable, { type: "insert", markup: "<tr><td>x</td></tr>" })).toEqual({
        status: "rejected",
        code: "invalid-html",
      });
      expect(applyVisualEdit(writable, { type: "moveTo", parent: "l1l1l1l1", index: 0 })).toEqual({
        status: "rejected",
        code: "invalid-target",
      });
      expect(applyVisualEdit({ ...writable, vid: "zzzzzzzz" }, { type: "remove" })).toEqual({
        status: "rejected",
        code: "unknown-vid",
      });
      expect(updates).toEqual([]);
      expect(source.get("html")).toBe(LIST);
    });

    it("refuses what the content model of a list does not take", () => {
      const { source, target, updates } = list("l2l2l2l2");
      for (const markup of ["<p>x</p>", "<ul><li>x</li></ul>"]) {
        expect(applyVisualEdit(target, { type: "insert", markup })).toEqual({
          status: "rejected",
          code: "invalid-html",
        });
      }
      expect(applyVisualEdit(target, { type: "wrap", tag: "div" })).toEqual({
        status: "rejected",
        code: "invalid-target",
      });
      expect(applyVisualEdit(target, { type: "moveTo", parent: null, index: 0 })).toEqual({
        status: "rejected",
        code: "invalid-target",
      });
      expect(updates).toEqual([]);
      expect(applyVisualEdit(target, { type: "insert", markup: "<li>Four</li>" })).toMatchObject({
        status: "applied",
      });
      expect(source.get("html")).toContain(">Two</li><li data-vid=");
    });
  });

  describe("duplicate", () => {
    const CARD =
      '<div class="card virta-cdcdcdcd" data-vid="cdcdcdcd">' +
      '<b class="virta-bbbbbbbb" data-vid="bbbbbbbb">Hi</b><i data-vid="iiiiiiii">x</i></div>';
    const CSS =
      ".virta-cdcdcdcd {\n  padding: 8px;\n  color: red;\n}\n" +
      ".virta-bbbbbbbb {\n  font-weight: 700;\n}\n" +
      "@media (max-width: 390px) {\n  .virta-cdcdcdcd {\n    padding: 4px;\n  }\n}\n";

    function card() {
      const doc = createPageSourceDoc({ html: CARD, managedCss: CSS }, "system");
      const source = pageSourceDoc(doc);
      const updates: Uint8Array[] = [];
      doc.on("update", (update: Uint8Array) => updates.push(update));
      const target = (vid: string, breakpointId = "desktop"): VisualTarget => ({
        source,
        vid,
        breakpointId,
        breakpoints: BREAKPOINTS,
        canWrite: true,
      });
      return { source, target, updates };
    }

    const read = (css: string, vid: string, breakpoint = "desktop") =>
      readDeclarations(css, vid, breakpoint, BREAKPOINTS);

    it("gives the copy and its descendants styles of their own, at every breakpoint", () => {
      const { source, target, updates } = card();
      const result = applyVisualEdit(target("cdcdcdcd"), { type: "duplicate" });
      expect(updates).toHaveLength(1);
      const copy = result.status === "applied" ? result.created![0]! : "";
      const tree = locate(source.get("html"));
      const [bold, italic] = tree.elements.get(copy)!.children;
      expect(source.get("html")).toContain(
        `<div class="card virta-${copy}" data-vid="${copy}"><b class="virta-${bold}" ` +
          `data-vid="${bold}">Hi</b><i data-vid="${italic}">x</i></div>`,
      );
      const css = source.get("managedCss");
      expect(read(css, copy)).toEqual({ padding: "8px", color: "red" });
      expect(read(css, copy, "mobile")).toEqual({ padding: "4px" });
      expect(read(css, bold!)).toEqual({ "font-weight": "700" });
      expect(read(css, "cdcdcdcd", "mobile")).toEqual({ padding: "4px" });
      // One undo step takes the copy and its rules away.
      expect(sourceUndo(source.text("html")).undo()).toBe(true);
      expect(source.get("html")).toBe(CARD);
      expect(source.get("managedCss")).toBe(CSS);
    });

    it("keeps the copy as it is when the original changes, and the other way round", () => {
      const { source, target } = card();
      const result = applyVisualEdit(target("cdcdcdcd"), { type: "duplicate" });
      const copy = result.status === "applied" ? result.created![0]! : "";
      applyVisualEdit(target("cdcdcdcd", "mobile"), { type: "style", decls: { padding: "2px" } });
      applyVisualEdit(target("cdcdcdcd"), { type: "style", decls: { color: "blue" } });
      expect(read(source.get("managedCss"), copy)).toEqual({ padding: "8px", color: "red" });
      expect(read(source.get("managedCss"), copy, "mobile")).toEqual({ padding: "4px" });

      // The copy can unset what it took from the original.
      applyVisualEdit(target(copy), { type: "style", decls: { color: null } });
      applyVisualEdit(target(copy, "mobile"), { type: "style", decls: { padding: "12px" } });
      expect(read(source.get("managedCss"), copy)).toEqual({ padding: "8px" });
      expect(read(source.get("managedCss"), copy, "mobile")).toEqual({ padding: "12px" });
      expect(read(source.get("managedCss"), "cdcdcdcd")).toEqual({ padding: "8px", color: "blue" });
      expect(read(source.get("managedCss"), "cdcdcdcd", "mobile")).toEqual({ padding: "2px" });
    });
  });

  describe("in Tailwind mode", () => {
    it("writes utility classes in html and nothing in managedCss", () => {
      const { source, target, updates } = setup({ writeTailwind: true });
      const result = applyVisualEdit(target, {
        type: "style",
        decls: { padding: "16px", "background-color": "var(--color-brand)" },
      });
      expect(result).toEqual({ status: "applied" });
      expect(updates).toHaveLength(1);
      expect(source.get("managedCss")).toBe("");
      expect(source.get("html")).toContain(
        'class="title p-4 bg-[color:var(--color-brand)]" data-vid="b2c3d4e5"',
      );
    });

    it("names a border width bound to a unitless variable as a length", () => {
      const { source, target } = setup({ writeTailwind: true });
      applyVisualEdit(target, {
        type: "style",
        decls: { "border-width": "calc(var(--stroke-1) * 1px)" },
      });
      expect(source.get("html")).toContain(
        'class="title border-[length:calc(var(--stroke-1)_*_1px)]"',
      );
    });

    it("replaces the conflicting utility and keeps the other classes", () => {
      const { source, target } = setup({ writeTailwind: true });
      applyVisualEdit(target, { type: "style", decls: { padding: "8px" } });
      applyVisualEdit(target, { type: "style", decls: { padding: "16px" } });
      expect(source.get("html")).toContain('class="title p-4"');
      expect(applyVisualEdit(target, { type: "style", decls: { padding: "16px" } })).toEqual({
        status: "unchanged",
      });
    });

    it("prefixes a non-default breakpoint with its media query", () => {
      const { source, target } = setup({ writeTailwind: true, breakpointId: "mobile" });
      applyVisualEdit(target, { type: "style", decls: { "font-size": "14px" } });
      expect(source.get("html")).toContain(
        'class="title [@media(max-width:390px)]:text-[length:14px]"',
      );
    });

    it("clears the same properties from the managed rule at that breakpoint, in one step", () => {
      const css =
        ".virta-b2c3d4e5 {\n  padding-top: 4px;\n  color: red;\n}\n" +
        "@media (max-width: 390px) {\n  .virta-b2c3d4e5 {\n    padding: 2px;\n  }\n}\n";
      const { source, target, updates } = setup({ writeTailwind: true }, css);
      applyVisualEdit(target, { type: "style", decls: { padding: "16px" } });
      expect(updates).toHaveLength(1);
      expect(source.get("html")).toContain('class="title p-4"');
      expect(source.get("managedCss")).toBe(
        ".virta-b2c3d4e5 {\n  color: red;\n}\n" +
          "@media (max-width: 390px) {\n  .virta-b2c3d4e5 {\n    padding: 2px;\n  }\n}\n",
      );
    });

    it("splits a managed shorthand that covers the written side, keeping the other sides", () => {
      const css = ".virta-b2c3d4e5 {\n  padding: 16px !important;\n  margin: 4px 8px;\n}\n";
      const { source, target } = setup({ writeTailwind: true }, css);
      applyVisualEdit(target, { type: "style", decls: { "padding-left": "8px" } });
      expect(source.get("html")).toContain('class="title pl-2"');
      expect(source.get("managedCss")).toBe(
        ".virta-b2c3d4e5 {\n  margin: 4px 8px;\n  padding-top: 16px !important;\n" +
          "  padding-right: 16px !important;\n  padding-bottom: 16px !important;\n}\n",
      );
    });

    it("removes the class attribute when no class is left", () => {
      const { source, target } = setup({ writeTailwind: true });
      source.text("html").delete(0, source.get("html").length);
      source.text("html").insert(0, '<h1 class="p-4" data-vid="b2c3d4e5">Hello</h1>');
      applyVisualEdit(target, { type: "style", decls: { padding: null } });
      expect(source.get("html")).toBe('<h1 data-vid="b2c3d4e5">Hello</h1>');
    });

    it("rejects what the managed sheet rejects", () => {
      const { source, target } = setup({ writeTailwind: true });
      expect(applyVisualEdit(target, { type: "style", decls: { color: "red; x: y" } })).toEqual({
        status: "rejected",
        code: "invalid-value",
      });
      expect(source.get("html")).toBe(HTML);
    });
  });
  describe("detach", () => {
    const BUTTON = {
      tag: "v-button",
      props: [],
      variants: [{ name: "variant", values: ["primary", "ghost"] }],
      slots: [{ name: "" }],
      template:
        '<button class="btn virta-r0000001" data-vid="r0000001"><span class="virta-r0000002" data-vid="r0000002"><slot></slot></span></button>',
      css:
        ".btn { border: 0; }\n.virta-r0000001 {\n  padding: 8px;\n  color: red;\n}\n" +
        ".virta-r0000002 {\n  font-weight: 700;\n}\n" +
        "@media (max-width: 390px) {\n  .virta-r0000002 {\n    font-size: 12px;\n  }\n}\n",
    };
    const PAGE =
      '<main data-vid="a1b2c3d4"><v-button variant="ghost" class="virta-hhhhhhhh" data-vid="hhhhhhhh">Go</v-button></main>';
    const OWN = ".virta-hhhhhhhh {\n  color: blue;\n}\n";

    it("replaces the instance and copies the master's managed rules in one undo step", () => {
      const doc = createPageSourceDoc({ html: PAGE, managedCss: OWN }, "system");
      const source = pageSourceDoc(doc);
      const updates: Uint8Array[] = [];
      doc.on("update", (update: Uint8Array) => updates.push(update));
      const result = applyVisualEdit(
        {
          source,
          vid: "hhhhhhhh",
          breakpointId: "desktop",
          breakpoints: BREAKPOINTS,
          canWrite: true,
        },
        { type: "detach", definitions: [BUTTON] },
      );
      expect(updates).toHaveLength(1);
      const [label] = result.status === "applied" ? result.created! : [];
      expect(source.get("html")).toBe(
        `<main data-vid="a1b2c3d4"><button class="btn virta-hhhhhhhh" data-vid="hhhhhhhh"><span class="virta-${label}" data-vid="${label}">Go</span></button></main>`,
      );
      const css = source.get("managedCss");
      const read = (vid: string, breakpoint = "desktop") =>
        readDeclarations(css, vid, breakpoint, BREAKPOINTS);
      // The host keeps its own color; the master's root only adds the padding.
      expect(read("hhhhhhhh")).toEqual({ color: "blue", padding: "8px" });
      expect(read(label!)).toEqual({ "font-weight": "700" });
      expect(read(label!, "mobile")).toEqual({ "font-size": "12px" });
      expect(sourceUndo(source.text("html")).undo()).toBe(true);
      expect(source.get("html")).toBe(PAGE);
      expect(source.get("managedCss")).toBe(OWN);
    });

    it("writes a held edit to the detached element in the same undo step", () => {
      const derived = deriveVid("hhhhhhhh", "r0000002");
      // A page element already carries the derived vid: the detached one gets a fresh vid.
      const page = PAGE.replace("</main>", `<i data-vid="${derived}">x</i></main>`);
      const source = pageSourceDoc(createPageSourceDoc({ html: page }, "system"));
      const result = applyVisualEdit(
        {
          source,
          vid: "hhhhhhhh",
          breakpointId: "desktop",
          breakpoints: BREAKPOINTS,
          canWrite: true,
        },
        {
          type: "detach",
          definitions: [BUTTON],
          follow: { templateVid: "r0000002", edit: { type: "style", decls: { color: "green" } } },
        },
      );
      if (result.status !== "applied" || !result.followed) throw new Error("not followed");
      const { vid, applied } = result.followed;
      expect(applied).toBe(true);
      expect(vid).not.toBe(derived);
      expect(result.created).toContain(vid);
      expect(readDeclarations(source.get("managedCss"), vid, "desktop", BREAKPOINTS)).toEqual({
        "font-weight": "700",
        color: "green",
      });
      expect(locate(source.get("html")).duplicates.size).toBe(0);
      expect(sourceUndo(source.text("html")).undo()).toBe(true);
      expect(source.get("html")).toBe(page);
      expect(source.get("managedCss")).toBe("");
    });

    it("detaches even when the held edit cannot be written, and says so", () => {
      const source = pageSourceDoc(createPageSourceDoc({ html: PAGE }, "system"));
      const result = applyVisualEdit(
        {
          source,
          vid: "hhhhhhhh",
          breakpointId: "desktop",
          breakpoints: BREAKPOINTS,
          canWrite: true,
        },
        {
          type: "detach",
          definitions: [BUTTON],
          follow: {
            templateVid: "r0000002",
            edit: { type: "attribute", name: "data-vid", value: "x" },
          },
        },
      );
      expect(result.status === "applied" && result.followed?.applied).toBe(false);
      expect(source.get("html")).not.toContain("<v-button");
    });

    it("rejects an element that is not an instance", () => {
      const { target } = setup();
      expect(applyVisualEdit(target, { type: "detach", definitions: [BUTTON] })).toEqual({
        status: "rejected",
        code: "invalid-target",
      });
    });
  });
  describe("edit from instance", () => {
    it("writes a master's template and css through masterSource", () => {
      const master = componentSourceDoc(
        createComponentSourceDoc(
          { template: '<button data-vid="r0000001"><b data-vid="r0000002">Hi</b></button>' },
          "system",
        ),
      );
      const target: VisualTarget = {
        source: masterSource(master),
        vid: "r0000002",
        breakpointId: "desktop",
        breakpoints: BREAKPOINTS,
        canWrite: true,
      };
      expect(applyVisualEdit(target, { type: "text", text: "Pay" }).status).toBe("applied");
      expect(applyVisualEdit(target, { type: "style", decls: { color: "red" } }).status).toBe(
        "applied",
      );
      expect(master.get("template")).toBe(
        '<button data-vid="r0000001"><b data-vid="r0000002" class="virta-r0000002">Pay</b></button>',
      );
      expect(readDeclarations(master.get("css"), "r0000002", "desktop", BREAKPOINTS)).toEqual({
        color: "red",
      });
    });

    it("moves only the target instance to another tag", () => {
      const html =
        '<main data-vid="a1b2c3d4"><v-button data-vid="hhhhhhhh" variant="ghost">Go</v-button>' +
        '<v-button data-vid="iiiiiiii">Two</v-button></main>';
      const source = pageSourceDoc(createPageSourceDoc({ html }, "system"));
      const target: VisualTarget = {
        source,
        vid: "hhhhhhhh",
        breakpointId: "desktop",
        breakpoints: BREAKPOINTS,
        canWrite: true,
      };
      expect(applyVisualEdit(target, { type: "retag", tag: "v-button-copy" }).status).toBe(
        "applied",
      );
      expect(source.get("html")).toBe(
        '<main data-vid="a1b2c3d4"><v-button-copy data-vid="hhhhhhhh" variant="ghost">Go</v-button-copy>' +
          '<v-button data-vid="iiiiiiii">Two</v-button></main>',
      );
    });
  });
});
