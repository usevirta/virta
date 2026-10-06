import { createPageSourceDoc, pageSourceDoc, pageSourceToJSON } from "@virta/schema";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { forkPageSourceState } from "./pages.service";

const vids = (html: string) => [...html.matchAll(/data-vid="([^"]+)"/g)].map((match) => match[1]);

describe("forkPageSourceState", () => {
  it("copies html, css, js and managedCss with identical data-vid values", () => {
    const source = createPageSourceDoc(
      {
        html: '<main data-vid="a1b2c3d4"><h1 data-vid="e5f6g7h8">Hi</h1></main>',
        css: "h1 { color: red; }",
        js: "console.info('ready');",
        managedCss: ".virta-e5f6g7h8 { padding: 8px; }",
      },
      "system",
    );
    // Later edits arrive as updates after the checkpoint and must be part of the copy.
    const checkpoint = Y.encodeStateAsUpdate(source);
    const before = Y.encodeStateVector(source);
    pageSourceDoc(source)
      .text("html")
      .insert(source.getText("html").length, '<p data-vid="i9j0k1l2">More</p>');
    const update = Y.encodeStateAsUpdate(source, before);

    const fork = new Y.Doc();
    Y.applyUpdate(fork, forkPageSourceState({ checkpoint, updates: [update] }));

    const copied = pageSourceToJSON(fork);
    expect(copied).toEqual(pageSourceToJSON(source));
    expect(vids(copied.html)).toEqual(["a1b2c3d4", "e5f6g7h8", "i9j0k1l2"]);
  });

  it("forks an empty source into an empty document", () => {
    const fork = new Y.Doc();
    Y.applyUpdate(fork, forkPageSourceState({ checkpoint: null, updates: [] }));
    expect(pageSourceToJSON(fork)).toEqual({ html: "", css: "", js: "", managedCss: "" });
  });

  it("does not share history with the source", () => {
    const source = createPageSourceDoc({ html: '<p data-vid="aaaaaaaa">x</p>' }, "system");
    const fork = new Y.Doc();
    Y.applyUpdate(
      fork,
      forkPageSourceState({ checkpoint: Y.encodeStateAsUpdate(source), updates: [] }),
    );
    expect(Y.decodeStateVector(Y.encodeStateVector(fork)).has(source.clientID)).toBe(false);
  });
});
