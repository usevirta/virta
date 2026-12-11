import { createPageSourceDoc, pageSourceDoc, transact } from "@virta/schema";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { applyVisualEdit } from "../visual/apply";
import { sourceUndo } from "./source-undo";

/** Stands for the Monaco binding: its transactions carry an instance as origin. */
class FakeBinding {}

const HTML = '<h1 class="title" data-vid="b2c3d4e5">Hello</h1>';
const BREAKPOINTS = {
  breakpoints: [{ id: "desktop", width: 1280 }],
  defaultBreakpointId: "desktop",
};

function setup() {
  const doc = createPageSourceDoc({ html: HTML }, "system");
  const source = pageSourceDoc(doc);
  const target = {
    source,
    vid: "b2c3d4e5",
    breakpointId: "desktop",
    breakpoints: BREAKPOINTS,
    canWrite: true,
  };
  return { doc, source, target };
}

describe("sourceUndo", () => {
  it("shares one history between html and managedCss, and keeps css and js apart", () => {
    const { doc, source } = setup();
    const html = sourceUndo(source.text("html"));
    expect(sourceUndo(source.text("managedCss"))).toBe(html);
    expect(sourceUndo(source.text("css"))).not.toBe(html);
    expect(sourceUndo(source.text("js"))).not.toBe(sourceUndo(source.text("css")));
    doc.destroy();
  });

  it("exists from the first visual edit, before any editor asked for it", () => {
    const { doc, source, target } = setup();
    applyVisualEdit(target, { type: "style", decls: { color: "red" } });
    expect(sourceUndo(source.text("html")).undo()).toBe(true);
    expect(source.get("html")).toBe(HTML);
    expect(source.get("managedCss")).toBe("");
    doc.destroy();
  });

  it("never undoes what a peer wrote", () => {
    const { doc, source, target } = setup();
    const history = sourceUndo(source.text("html"));
    applyVisualEdit(target, { type: "style", decls: { color: "red" } });
    history.manager.stopCapturing();
    // A peer's update arrives through the provider, with its own origin.
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    transact(peer, "user", () => {
      peer.getText("css").insert(0, "body{}");
      peer.getText("managedCss").insert(0, "/* peer */\n");
    });
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)), "provider");
    expect(history.undo()).toBe(true);
    expect(source.get("managedCss")).toBe("/* peer */\n");
    expect(source.get("html")).toBe(HTML);
    expect(history.undo()).toBe(false);
    doc.destroy();
    peer.destroy();
  });

  it("undoes typed and visual edits in the order they were made", () => {
    const { doc, source, target } = setup();
    const html = source.text("html");
    const history = sourceUndo(html, FakeBinding);
    doc.transact(() => {
      html.insert(0, "<p>typed</p>");
    }, new FakeBinding());
    history.manager.stopCapturing();
    applyVisualEdit(target, { type: "text", text: "Bye" });
    history.manager.stopCapturing();
    doc.transact(() => {
      source.text("managedCss").insert(0, "/* typed */");
    }, new FakeBinding());

    expect(history.undo()).toBe(true);
    expect(source.get("managedCss")).toBe("");
    expect(source.get("html")).toContain("Bye");
    expect(history.undo()).toBe(true);
    expect(source.get("html")).toBe(`<p>typed</p>${HTML}`);
    expect(history.undo()).toBe(true);
    expect(source.get("html")).toBe(HTML);
    expect(history.redo()).toBe(true);
    expect(source.get("html")).toBe(`<p>typed</p>${HTML}`);
    doc.destroy();
  });
});
