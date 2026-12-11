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

describe("vid reconciliation in the lock holder", () => {
  const PAGE = [
    '<main data-vid="mainmain">',
    '<h1 data-vid="titltitl">Checkout</h1>',
    '<p data-vid="introint">Review your order</p>',
    '<button data-vid="paypaypa" id="pay">Pay</button>',
    "</main>",
  ].join("");

  function holder(initial: string) {
    const doc = new Y.Doc();
    const text = doc.getText("html");
    transact(text, "system", () => {
      text.insert(0, initial);
    });
    const settled: { lost: string[]; present: ReadonlySet<string> }[] = [];
    const normalizer = createVidNormalizer({
      text,
      canWrite: () => true,
      generateVid: vids(),
      onSettled: (lost, present) => settled.push({ lost, present }),
    });
    /** The user replaces the whole text, as a paste over a select-all does. */
    const paste = (value: string) => {
      transact(text, "user", () => {
        text.delete(0, text.length);
        text.insert(0, value);
      });
    };
    return { doc, text, normalizer, settled, paste };
  }

  it("keeps the vids of matched elements when a rewritten page is pasted", () => {
    const { text, normalizer, settled, paste } = holder(PAGE);
    paste(
      [
        "<main>",
        "  <h1>Checkout</h1>",
        '  <button id="pay" class="cta">Pay now</button>',
        "  <footer>Terms</footer>",
        "</main>",
      ].join("\n"),
    );
    normalizer.flush();
    expect(text.toJSON()).toBe(
      [
        '<main data-vid="mainmain">',
        '  <h1 data-vid="titltitl">Checkout</h1>',
        '  <button data-vid="paypaypa" id="pay" class="cta">Pay now</button>',
        '  <footer data-vid="aaaaaaa1">Terms</footer>',
        "</main>",
      ].join("\n"),
    );
    expect(settled.at(-1)?.lost).toEqual(["introint"]);
    normalizer.dispose();
  });

  it("never gives the vid of a single removed element to a new one", () => {
    const { text, normalizer, settled, paste } = holder(PAGE);
    paste(PAGE.replace('<p data-vid="introint">Review your order</p>', "<p>Shipping</p>"));
    normalizer.flush();
    expect(text.toJSON()).toContain('<p data-vid="aaaaaaa1">Shipping</p>');
    expect(settled.at(-1)?.lost).toEqual(["introint"]);
    normalizer.dispose();
  });

  it("reports vids that came back as present after an undo", () => {
    const { text, normalizer, settled, paste } = holder(PAGE);
    const undo = sourceUndo(text);
    foldNormalizerIntoUndo(undo.manager);
    paste("<main><h1>Checkout</h1></main>");
    normalizer.flush();
    expect(settled.at(-1)?.lost.sort()).toEqual(["introint", "paypaypa"]);
    undo.undo();
    normalizer.flush();
    expect(text.toJSON()).toBe(PAGE);
    expect(settled.at(-1)?.lost).toEqual([]);
    expect([...(settled.at(-1)?.present ?? [])]).toContain("paypaypa");
    normalizer.dispose();
  });

  // Elements without text at the same places: only the vids they carry tell them apart.
  const IMAGES = [
    '<main data-vid="mainmain">',
    '<img data-vid="imag0001" src="1.png">',
    '<img data-vid="imag0002" src="2.png">',
    '<img data-vid="imag0003" src="3.png">',
    '<img data-vid="imag0004" src="4.png">',
    "</main>",
  ].join("");
  const img = (n: number) => `<img data-vid="imag000${n}" src="${n}.png">`;

  it("gives back the original vids when an edit that added elements is undone", () => {
    const { text, normalizer, settled, paste } = holder(IMAGES);
    const undo = sourceUndo(text);
    foldNormalizerIntoUndo(undo.manager);
    paste(IMAGES.replace(img(2), '<img src="a.png"><img src="b.png"><img src="c.png">'));
    normalizer.flush();
    expect(settled.at(-1)?.lost).toEqual(["imag0002"]);
    expect(undo.undo()).toBe(true);
    normalizer.flush();
    expect(text.toJSON()).toBe(IMAGES);
    expect(settled.at(-1)?.lost).not.toContain("imag0002");
    expect(settled.at(-1)?.present.has("imag0002")).toBe(true);
    expect(undo.redo()).toBe(true);
    expect(text.toJSON()).toContain('<img data-vid="aaaaaaa2" src="b.png">');
    normalizer.dispose();
  });

  it("keeps the vids of a block commented out and back in", () => {
    const { text, normalizer, settled, paste } = holder(IMAGES);
    paste(IMAGES.replace(img(1) + img(2), `<!--${img(1)}${img(2)}-->`));
    normalizer.flush();
    expect(settled.at(-1)?.lost).toEqual(["imag0001", "imag0002"]);
    // Uncommented while the two other images are removed in the same edit.
    paste(`<main data-vid="mainmain">${img(1)}${img(2)}</main>`);
    normalizer.flush();
    expect(text.toJSON()).toBe(`<main data-vid="mainmain">${img(1)}${img(2)}</main>`);
    expect(settled.at(-1)?.lost).toEqual(["imag0003", "imag0004"]);
  });

  it("keeps the vids of a cut block pasted after a pause", () => {
    vi.useFakeTimers();
    const { text, normalizer, settled, paste } = holder(IMAGES);
    paste(`<main data-vid="mainmain">${img(3)}${img(4)}</main>`);
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS);
    expect(settled.at(-1)?.lost).toEqual(["imag0001", "imag0002"]);
    // The cut block is pasted over the two remaining images.
    paste(`<main data-vid="mainmain">${img(1)}${img(2)}</main>`);
    vi.advanceTimersByTime(VID_NORMALIZE_DEBOUNCE_MS);
    expect(text.toJSON()).toBe(`<main data-vid="mainmain">${img(1)}${img(2)}</main>`);
    expect(settled.at(-1)?.lost).toEqual(["imag0003", "imag0004"]);
    normalizer.dispose();
  });

  it("converges with a peer that only reads the page", () => {
    const { doc, text, normalizer, paste } = holder(PAGE);
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    const peerText = peer.getText("html");
    const peerWrites: string[] = [];
    const reader = createVidNormalizer({ text: peerText, canWrite: () => false });
    peer.on("afterTransaction", (transaction: Y.Transaction) => {
      if (transaction.local) peerWrites.push(peerText.toJSON());
    });
    doc.on("update", (update: Uint8Array) => {
      Y.applyUpdate(peer, update, "remote");
    });
    paste(PAGE.replace(/ data-vid="[0-9a-z]{8}"/g, "").replace("<h1>", "<h1 class=title>"));
    normalizer.flush();
    reader.flush();
    expect(peerText.toJSON()).toBe(text.toJSON());
    expect(text.toJSON()).toBe(
      PAGE.replace('<h1 data-vid="titltitl">', '<h1 data-vid="titltitl" class=title>'),
    );
    expect(peerWrites).toEqual([]);
    normalizer.dispose();
    reader.dispose();
  });
});
