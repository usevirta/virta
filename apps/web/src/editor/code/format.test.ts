import { applyEdits } from "@virta/schema/vid";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { applyMinimalDiff, formatDocument, minimalEdits } from "./format";
import { formatWithPrettier } from "./prettier";

const vidsOf = (html: string) => [...html.matchAll(/data-vid="([0-9a-z]{8})"/g)].map((m) => m[1]);

const MESSY = [
  '<header class="site-header" data-vid="hf2k7m1n">',
  '  <a class="brand" href="#" data-vid="bf5x9q3w">acme</a>',
  "</header>",
  '<main   class="done"    data-vid="md612z8x"><section data-vid="dk7c3v9b" class="card"><h1 data-vid="dh1t6y3u">Thank you</h1>',
  '<p data-vid="ey9w5e2r"   >Order #4821</p></section></main>',
  "",
].join("\n");

function textWith(value: string): Y.Text {
  const doc = new Y.Doc();
  const text = doc.getText("html");
  text.insert(0, value);
  return text;
}

describe("format document", () => {
  it("keeps every data-vid", async () => {
    const formatted = await formatWithPrettier(MESSY, "html");
    expect(formatted).not.toBe(MESSY);
    expect(vidsOf(formatted)).toEqual(vidsOf(MESSY));
  });

  it("applies a minimal diff: unchanged regions keep their Yjs items", async () => {
    const text = textWith(MESSY);
    const doc = text.doc;
    if (!doc) throw new Error("detached");
    // Anchors inside text Prettier leaves alone: the header block and the brand link.
    const header = MESSY.indexOf("site-header");
    const brand = MESSY.indexOf("acme");
    const anchors = [header, brand].map((index) =>
      Y.createRelativePositionFromTypeIndex(text, index),
    );
    let removed = 0;
    text.observe((event) => {
      for (const op of event.changes.delta) removed += op.delete ?? 0;
    });
    const result = await formatDocument(text, "html", formatWithPrettier);
    expect(result).toBe("formatted");
    const formatted = await formatWithPrettier(MESSY, "html");
    expect(text.toJSON()).toBe(formatted);
    // The untouched header text is the same items, not deleted and inserted again.
    const resolved = anchors.map(
      (anchor) => Y.createAbsolutePositionFromRelativePosition(anchor, doc)?.index,
    );
    expect(resolved).toEqual([formatted.indexOf("site-header"), formatted.indexOf("acme")]);
    // Far fewer characters removed than a whole-text replacement would.
    expect(removed).toBeLessThan(MESSY.length / 4);
  });

  it("is one undo step and does nothing on formatted code", async () => {
    const text = textWith(MESSY);
    const undo = new Y.UndoManager(text, { trackedOrigins: new Set(["user"]) });
    await formatDocument(text, "html", formatWithPrettier);
    expect(undo.undoStack).toHaveLength(1);
    expect(await formatDocument(text, "html", formatWithPrettier)).toBe("unchanged");
    undo.undo();
    expect(text.toJSON()).toBe(MESSY);
  });

  it("drops a result when the text changed while formatting", async () => {
    const text = textWith(".a{color:red}");
    const result = await formatDocument(text, "css", async (code, language) => {
      text.insert(0, "/* typed */");
      return formatWithPrettier(code, language);
    });
    expect(result).toBe("stale");
    expect(text.toJSON()).toBe("/* typed */.a{color:red}");
  });

  it("formats CSS and JavaScript", async () => {
    expect(await formatWithPrettier(".a{color:red}", "css")).toBe(".a {\n  color: red;\n}\n");
    expect(await formatWithPrettier("const a={b:1}", "javascript")).toBe("const a = { b: 1 };\n");
  });

  it("computes edits that rebuild the target", () => {
    for (const [before, after] of [
      ["abc", "abc"],
      ["", "x"],
      ["x", ""],
      ["<a  href=x>", '<a href="x">'],
      ["one\ntwo\nthree", "one\n  two\nthree\n"],
    ] as const) {
      expect(applyEdits(before, minimalEdits(before, after))).toBe(after);
    }
    expect(minimalEdits("<a  b>", "<a b>")).toEqual([
      { index: expect.any(Number) as number, deleteCount: 1, insert: "" },
    ]);
    const text = textWith("a  b");
    expect(applyMinimalDiff(text, "a b", "user")).toBe(1);
    expect(text.toJSON()).toBe("a b");
  });
});
