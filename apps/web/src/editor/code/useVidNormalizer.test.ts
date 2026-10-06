import { transact } from "@virta/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { sourceUndo } from "./source-undo";
import {
  createVidNormalizer,
  foldNormalizerIntoUndo,
  VID_NORMALIZE_DEBOUNCE_MS,
} from "./useVidNormalizer";

/** Deterministic vids: aaaaaaa1, aaaaaaa2, … */
function vids() {
  let n = 0;
  return () => `aaaaaaa${(n += 1)}`;
}

function setup(initial: string, canWrite = () => true) {
  const doc = new Y.Doc();
  const text = doc.getText("html");
  // Content that came from the server, before this client edits.
  const server = new Y.Doc();
  server.getText("html").insert(0, initial);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
  const writes: string[] = [];
  doc.on("afterTransaction", (transaction: Y.Transaction) => {
    if (transaction.origin === "normalizer") writes.push(text.toJSON());
  });
  const normalizer = createVidNormalizer({ text, canWrite, generateVid: vids() });
  /** The user types: a local `user` transaction, like the editor binding. */
  const type = (index: number, value: string) => {
    transact(text, "user", () => {
      text.insert(index, value);
    });
  };
  return { doc, text, normalizer, writes, type };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("vid normalizer", () => {
  it("runs once after the typing pause", () => {
    vi.useFakeTimers();
    const { text, writes, type, normalizer } = setup('<main data-vid="mainmain"></main>');
    type(26, "<p>");
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS / 2);
    type(29, "Hi</p>");
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS - 1);
    expect(writes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(writes).toHaveLength(1);
    expect(text.toJSON()).toBe('<main data-vid="mainmain"><p data-vid="aaaaaaa1">Hi</p></main>');
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS * 5);
    expect(writes).toHaveLength(1);
    normalizer.dispose();
  });

  it("runs on blur without waiting for the pause, and only once", () => {
    vi.useFakeTimers();
    const { text, writes, type, normalizer } = setup("");
    type(0, "<section></section>");
    normalizer.flush();
    expect(writes).toHaveLength(1);
    expect(text.toJSON()).toBe('<section data-vid="aaaaaaa1"></section>');
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS * 2);
    expect(writes).toHaveLength(1);
    // Nothing missing: a blur writes nothing.
    normalizer.flush();
    expect(writes).toHaveLength(1);
    normalizer.dispose();
  });

  it("never writes without the lock", () => {
    vi.useFakeTimers();
    const { text, writes, type, normalizer } = setup("<div></div>", () => false);
    type(11, "<p></p>");
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS * 3);
    normalizer.flush();
    expect(writes).toEqual([]);
    expect(text.toJSON()).toBe("<div></div><p></p>");
    normalizer.dispose();
  });

  it("ignores other clients' edits and keeps the original of a pasted duplicate", () => {
    vi.useFakeTimers();
    const { doc, text, writes, type, normalizer } = setup('<p data-vid="keepkeep">A</p>');
    // A remote update (another client before this one took the lock) does not trigger a run.
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    remote.getText("html").insert(0, "<i></i>");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)));
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS * 2);
    expect(writes).toEqual([]);
    // The user pastes a copy of the paragraph after it: the copy gets a new vid.
    type(text.length, '<p data-vid="keepkeep">B</p>');
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS);
    expect(writes).toHaveLength(1);
    expect(text.toJSON()).toMatch(
      /^<i data-vid="aaaaaaa\d"><\/i><p data-vid="keepkeep">A<\/p><p data-vid="aaaaaaa\d">B<\/p>$/,
    );
    normalizer.dispose();
  });

  it("undo after normalization reverts the user's edit with its vid, leaving clean HTML", () => {
    vi.useFakeTimers();
    const original = '<main data-vid="mainmain">\n</main>';
    const { text, type, normalizer } = setup(original);
    const undo = sourceUndo(text);
    foldNormalizerIntoUndo(undo.manager);
    type(27, "<div>Hello</div>");
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS);
    expect(text.toJSON()).toBe(
      '<main data-vid="mainmain">\n<div data-vid="aaaaaaa1">Hello</div></main>',
    );
    // One step: the user's insertion and the vid added to it.
    expect(undo.manager.undoStack).toHaveLength(1);
    expect(undo.undo()).toBe(true);
    expect(text.toJSON()).toBe(original);
    expect(undo.manager.undoStack).toHaveLength(0);
    // Redo brings back the element with its vid.
    expect(undo.redo()).toBe(true);
    expect(text.toJSON()).toBe(
      '<main data-vid="mainmain">\n<div data-vid="aaaaaaa1">Hello</div></main>',
    );
    normalizer.dispose();
  });

  it("keeps earlier steps apart and never makes a vid-only step", () => {
    vi.useFakeTimers();
    const { text, type, normalizer } = setup("<b></b>");
    const undo = sourceUndo(text);
    foldNormalizerIntoUndo(undo.manager);
    // Content from the server lacked a vid: normalizing it is not an undo step.
    normalizer.flush();
    expect(text.toJSON()).toBe('<b data-vid="aaaaaaa1"></b>');
    expect(undo.manager.undoStack).toHaveLength(0);
    type(text.length, "<i></i>");
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS);
    type(text.length, "<u></u>");
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS);
    expect(text.toJSON()).toBe(
      '<b data-vid="aaaaaaa1"></b><i data-vid="aaaaaaa2"></i><u data-vid="aaaaaaa3"></u>',
    );
    expect(undo.manager.undoStack).toHaveLength(2);
    undo.undo();
    expect(text.toJSON()).toBe('<b data-vid="aaaaaaa1"></b><i data-vid="aaaaaaa2"></i>');
    undo.undo();
    expect(text.toJSON()).toBe('<b data-vid="aaaaaaa1"></b>');
    normalizer.dispose();
  });
});
