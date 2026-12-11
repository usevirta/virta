import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyEdits } from "./edits";
import { normalizeVids } from "./normalize";
import { collectVidElements } from "./parse";
import { reconcileVids } from "./reconcile";

function counter(): () => string {
  let n = 0;
  return () => `n${(++n).toString(36).padStart(7, "0")}`;
}

function reconcile(oldHtml: string, newHtml: string) {
  return reconcileVids(oldHtml, newHtml, { generateVid: counter() });
}

/** Vid of each element in document order. */
function vidsOf(html: string): string[] {
  return collectVidElements(html).map((element) => element.attribute?.value ?? "");
}

/** Vid of the first element whose own text is `text`. */
function vidOfText(html: string, text: string): string | undefined {
  return collectVidElements(html).find((element) => element.ownText === text)?.attribute?.value;
}

const stripVids = (html: string) => html.replace(/ data-vid="[0-9a-z]{8}"/g, "");

const OLD = [
  '<main data-vid="main0001">',
  '<header data-vid="head0001" class="top"><h1 data-vid="titl0001">Checkout</h1></header>',
  '<ul data-vid="list0001">',
  '<li data-vid="item0001">Apples</li>',
  '<li data-vid="item0002">Pears</li>',
  '<li data-vid="item0003">Plums</li>',
  "</ul>",
  '<button data-vid="butn0001" id="pay" class="btn btn-primary">Pay now</button>',
  "</main>",
].join("");

describe("reconcileVids", () => {
  it("keeps every vid when the page is rewritten with the same structure", () => {
    // Reformatted, vids dropped: every element sits where it was.
    const rewritten = stripVids(OLD).replace(/></g, ">\n  <");
    const result = reconcile(OLD, rewritten);
    expect(vidsOf(result.html)).toEqual(vidsOf(OLD));
    expect(result.unmatchedOldVids).toEqual([]);
    expect(result.matches).toHaveLength(vidsOf(OLD).length);
  });

  it("matches reordered siblings by their text", () => {
    const reordered = stripVids(OLD).replace(
      "<li>Apples</li><li>Pears</li><li>Plums</li>",
      "<li>Plums</li><li>Apples</li><li>Pears</li>",
    );
    const result = reconcile(OLD, reordered);
    expect(vidOfText(result.html, "Apples")).toBe("item0001");
    expect(vidOfText(result.html, "Pears")).toBe("item0002");
    expect(vidOfText(result.html, "Plums")).toBe("item0003");
    expect(result.unmatchedOldVids).toEqual([]);
  });

  it("matches an element whose classes and text changed by its id", () => {
    const renamed = stripVids(OLD)
      .replace('class="btn btn-primary">Pay now', 'class="cta cta--main">Pay')
      // Moved to the header: only the id ties it to the old button.
      .replace("<button", "<!--moved-->")
      .replace(/<!--moved-->[^]*<\/button>/, "")
      .replace("</h1>", '</h1><button id="pay" class="cta cta--main">Pay</button>');
    const result = reconcile(OLD, renamed);
    expect(vidOfText(result.html, "Pay")).toBe("butn0001");
  });

  it("reports removed elements as unmatched and never gives their vid to a new element", () => {
    const removed = stripVids(OLD)
      .replace("<li>Pears</li>", "")
      .replace("</main>", '<footer class="legal">Terms</footer></main>');
    const result = reconcile(OLD, removed);
    expect(result.unmatchedOldVids).toEqual(["item0002"]);
    expect(vidOfText(result.html, "Plums")).toBe("item0003");
    expect(vidsOf(result.html)).not.toContain("item0002");
    expect(vidOfText(result.html, "Terms")).toMatch(/^n/);
  });

  it("keeps vids the new markup already has and matches only the rest", () => {
    const partial = OLD.replace(' data-vid="item0002"', "").replace(
      '<button data-vid="butn0001"',
      "<button",
    );
    const result = reconcile(OLD, partial);
    expect(vidsOf(result.html)).toEqual(vidsOf(OLD));
  });

  it("does not match an element at the same place with another tag", () => {
    const result = reconcile('<div data-vid="aaaa0001"></div>', "<section></section>");
    expect(result.matches).toEqual([]);
    expect(result.unmatchedOldVids).toEqual(["aaaa0001"]);
    expect(vidsOf(result.html)).toEqual(["n0000001"]);
  });

  it("moves container vids with their content when cards are reordered", () => {
    const old = [
      '<main data-vid="mainmain">',
      '<div data-vid="carda000" class="card"><h3 data-vid="titlea00">Alpha</h3><p data-vid="desca000">first</p></div>',
      '<div data-vid="cardb000" class="card"><h3 data-vid="titleb00">Beta</h3><p data-vid="descb000">second</p></div>',
      "</main>",
    ].join("");
    const next =
      '<main><div class="card"><h3>Beta</h3><p>second</p></div><div class="card"><h3>Alpha</h3><p>first</p></div></main>';
    const elements = collectVidElements(reconcile(old, next).html);
    expect(elements.map((element) => element.attribute?.value)).toEqual([
      "mainmain",
      "cardb000",
      "titleb00",
      "descb000",
      "carda000",
      "titlea00",
      "desca000",
    ]);
  });

  it("lets a container whose text changed follow its children", () => {
    const old =
      '<section data-vid="sect0001"><h2 data-vid="head0001">Plans</h2><p data-vid="body0001">Pick one</p></section>';
    const next = "<section><h2>Plans</h2><p>Pick the plan that fits</p></section>";
    expect(vidsOf(reconcile(old, next).html).slice(0, 2)).toEqual(["sect0001", "head0001"]);
  });

  it("does not pass vids to a same-skeleton rewrite with different text", () => {
    const old = [
      '<section data-vid="hero0000"><button data-vid="buybuy00">Buy</button></section>',
      '<section data-vid="price000"><button data-vid="contact0">Contact sales</button></section>',
    ].join("");
    const next =
      "<section><button>Sign in</button></section><section><button>Delete account</button></section>";
    const result = reconcile(old, next);
    expect(result.matches).toEqual([]);
    expect(result.unmatchedOldVids).toEqual(["hero0000", "buybuy00", "price000", "contact0"]);
  });

  it("never matches two elements with different explicit ids", () => {
    const result = reconcile(
      '<button data-vid="save0000" id="save">Save</button>',
      '<button id="save-draft">Save</button>',
    );
    expect(result.matches).toEqual([]);
  });

  it("keeps a valid vid the new markup brings back when asked", () => {
    // Undo restored an element with its own vid, while the elements of the undone edit vanished.
    const old =
      '<main data-vid="mainmain"><p data-vid="fresh001">Hello</p><p data-vid="fresh002">World</p></main>';
    const next = '<main data-vid="mainmain"><p data-vid="introint">Hello</p></main>';
    expect(vidsOf(reconcileVids(old, next, { keepValidVids: true }).html)).toEqual([
      "mainmain",
      "introint",
    ]);
    expect(vidsOf(reconcileVids(old, next).html)).toEqual(["mainmain", "fresh001"]);
  });

  it("does not hand out a vid still written in the markup", () => {
    const old = '<div data-vid="aaaa0001"><p data-vid="aaaa0002">Hi</p></div>';
    const next = '<div><p>Hi</p></div><template><p data-vid="aaaa0002">Hi</p></template>';
    const result = reconcile(old, next);
    expect(vidsOf(result.html)).toEqual(["aaaa0001", "n0000001"]);
    expect(result.unmatchedOldVids).toEqual(["aaaa0002"]);
  });

  it("returns minimal edits against the new markup", () => {
    const rewritten = stripVids(OLD).replace("<li>Pears</li>", "<li>Pears</li><li>Figs</li>");
    const result = reconcile(OLD, rewritten);
    expect(applyEdits(rewritten, result.edits)).toBe(result.html);
    expect(normalizeVids(result.html, OLD).edits).toEqual([]);
  });

  it("is deterministic", () => {
    const rewritten = stripVids(OLD).replace("<li>Apples</li>", "<li>Apples</li><li>Apples</li>");
    expect(reconcile(OLD, rewritten)).toEqual(reconcile(OLD, rewritten));
  });

  it("never assigns a vid twice", () => {
    const tags = fc.constantFrom("div", "p", "span", "li", "section");
    const node = fc.record({
      tag: tags,
      text: fc.constantFrom("", "a", "b", "Buy", "Read more"),
      id: fc.constantFrom(null, "x", "y"),
      cls: fc.constantFrom("", "card", "card big", "btn"),
    });
    const markup = (nodes: { tag: string; text: string; id: string | null; cls: string }[]) =>
      nodes
        .map(
          (n) =>
            `<${n.tag}${n.id ? ` id="${n.id}"` : ""}${n.cls ? ` class="${n.cls}"` : ""}>${n.text}</${n.tag}>`,
        )
        .join("");
    fc.assert(
      fc.property(fc.array(node, { maxLength: 20 }), fc.array(node, { maxLength: 20 }), (a, b) => {
        const old = normalizeVids(markup(a), undefined, { generateVid: counter() }).html;
        const next = `${old.replace(/ data-vid="n00000[0-9a-z]{2}"/g, (m, offset: number) => (offset % 3 === 0 ? "" : m))}${markup(b)}`;
        const result = reconcileVids(old, next);
        const vids = vidsOf(result.html);
        expect(new Set(vids).size).toBe(vids.length);
        const kept = new Set(result.matches.map((match) => match.vid));
        expect(kept.size).toBe(result.matches.length);
        for (const vid of result.unmatchedOldVids) expect(vids).not.toContain(vid);
        expect(applyEdits(next, result.edits)).toBe(result.html);
      }),
    );
  });

  it("reconciles a 2,000-element page in under 200 ms", () => {
    const rows = Array.from(
      { length: 400 },
      (_, i) =>
        `<li class="row${i % 7 === 0 ? " row--odd" : ""}"><a href="#${i}">Item ${i}</a><span>Price</span><em>${i % 3}</em><button class="buy">Buy</button></li>`,
    );
    const old = normalizeVids(`<ul>${rows.join("")}</ul>`).html;
    expect(collectVidElements(old)).toHaveLength(2001);
    // An agent rewrote the page: vids gone, markup reformatted, some rows swapped.
    const next = stripVids(old)
      .replace(/<li /g, "\n  <li ")
      .replace('<a href="#5">Item 5</a>', '<a href="#6">Item 6</a>');
    // Best of a few runs after a warm-up: the bound is on the algorithm, not on a busy machine.
    reconcileVids(old, next);
    let elapsed = Infinity;
    let result = reconcileVids(old, next);
    for (let run = 0; run < 3; run++) {
      const start = performance.now();
      result = reconcileVids(old, next);
      elapsed = Math.min(elapsed, performance.now() - start);
    }
    expect(elapsed).toBeLessThan(200);
    expect(result.unmatchedOldVids.length).toBeLessThan(5);
  });
});
