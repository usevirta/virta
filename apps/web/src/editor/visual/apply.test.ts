import { createPageSourceDoc, pageSourceDoc } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { sourceUndo } from "../code/source-undo";
import { applyVisualEdit, withManagedClasses, type VisualTarget } from "./apply";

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
});
