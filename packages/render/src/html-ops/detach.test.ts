import { applyEdits } from "@virta/schema/vid";
import { describe, expect, it } from "vitest";
import { detach, type ExpandInstance, type InstanceExpansion } from "./detach";
import { HtmlOpError } from "./locate";

// The expansions below are written as the component engine gives them (`expandHtml` with markers,
// shallow): the engine itself is tested against `detach` in the web app, where it is available.

function counter(prefix = "n") {
  let n = 0;
  return () => `${prefix}${String(++n).padStart(7, "0")}`;
}

/** An `expand` returning fixed expansions by tag, for the given instance source only. */
function expandWith(
  expansions: Record<string, (source: string) => string>,
  rest: Partial<InstanceExpansion> = {},
): ExpandInstance {
  return ({ tag, html }) => {
    const render = expansions[tag];
    return render
      ? {
          html: render(html),
          encapsulation: "light",
          attributes: new Set(["variant", "title"]),
          ...rest,
        }
      : null;
  };
}

describe("detach", () => {
  it("keeps several expanded roots and the slotted children in a div holding the host vid", () => {
    const instance =
      '<v-card data-vid="host0001" title="Hi" id="promo"><p data-vid="slot0001">Body</p></v-card>';
    const expand = expandWith({
      "v-card": () =>
        '<v-card data-vid="host0001" title="Hi" id="promo">' +
        '<h3 data-vid="d0000001" data-virta-part="t0000001">Hi</h3>' +
        '<div data-vid="d0000002" data-virta-part="t0000002"><p data-vid="slot0001">Body</p></div>' +
        '<span data-virta-part="">tail</span></v-card>',
    });
    const html = `<main data-vid="main0001">\n  ${instance}\n</main>`;
    const result = detach(html, "host0001", expand, { generateVid: counter() });
    expect(result.html).toBe(
      '<main data-vid="main0001">\n  <div id="promo" data-vid="host0001">' +
        '<h3 data-vid="d0000001">Hi</h3><div data-vid="d0000002"><p data-vid="slot0001">Body</p></div>' +
        '<span data-vid="n0000001">tail</span></div>\n</main>',
    );
    expect(result.parts).toEqual([
      { templateVid: "t0000001", vid: "d0000001" },
      { templateVid: "t0000002", vid: "d0000002" },
    ]);
    expect(result.created).toEqual(["d0000001", "d0000002", "n0000001"]);
    expect(applyEdits(html, result.edits)).toBe(result.html);
  });

  it("moves the host vid and attributes onto a single template root", () => {
    const html =
      '<div data-vid="wrap0001"><v-button data-vid="host0002" variant="ghost" class="cta virta-host0002" style="margin: 0">Go</v-button></div>';
    const expand = expandWith({
      "v-button": () =>
        '<v-button data-vid="host0002" variant="ghost" class="cta virta-host0002" style="margin: 0">' +
        '<button class="btn virta-r0000001" style="padding: 4px" data-vid="d0000001" data-virta-part="r0000001">' +
        '<span class="virta-r0000002" data-vid="d0000002" data-virta-part="r0000002">Go</span>' +
        '<v-icon data-vid="d0000003" data-virta-part="r0000003"></v-icon></button></v-button>',
    });
    const result = detach(html, "host0002", expand);
    expect(result.html).toBe(
      '<div data-vid="wrap0001"><button class="btn virta-host0002 cta" style="padding: 4px; margin: 0" data-vid="host0002">' +
        '<span class="virta-d0000002" data-vid="d0000002">Go</span><v-icon data-vid="d0000003"></v-icon></button></div>',
    );
    expect(result.managed).toEqual([
      { from: "r0000001", to: "host0002" },
      { from: "r0000002", to: "d0000002" },
    ]);
    expect(result.parts[0]).toEqual({ templateVid: "r0000001", vid: "host0002" });
    expect(result.created).toEqual(["d0000002", "d0000003"]);
  });

  it("gives a new vid to an expanded element whose vid the page uses already", () => {
    const html = '<v-button data-vid="host0003"></v-button><p data-vid="d0000002">x</p>';
    const expand = expandWith({
      "v-button": () =>
        '<v-button data-vid="host0003"><b data-vid="d0000001" data-virta-part="r0000001"></b>' +
        '<i data-vid="d0000002" data-virta-part="r0000002"></i></v-button>',
    });
    const result = detach(html, "host0003", expand, { generateVid: counter("m") });
    expect(result.parts).toEqual([
      { templateVid: "r0000001", vid: "d0000001" },
      { templateVid: "r0000002", vid: "m0000001" },
    ]);
    expect(result.html.match(/d0000002/g)).toHaveLength(1);
  });

  it("wraps a shadow DOM component with its declarative shadow root and no vids inside", () => {
    const html = '<v-badge data-vid="host0004"><span data-vid="slot0004">New</span></v-badge>';
    const expand = expandWith(
      {
        "v-badge": () =>
          '<v-badge data-vid="host0004"><template shadowrootmode="open"><style>b { color: red; }</style>' +
          '<b data-vid="d0000001" data-virta-part="b0000001"><slot></slot></b></template>' +
          '<span data-vid="slot0004">New</span></v-badge>',
      },
      { encapsulation: "shadow" },
    );
    const result = detach(html, "host0004", expand);
    expect(result.html).toBe(
      '<div data-vid="host0004"><template shadowrootmode="open"><style>b { color: red; }</style><b><slot></slot></b></template><span data-vid="slot0004">New</span></div>',
    );
    expect(result.created).toEqual([]);
  });

  it("refuses an element that is not an instance", () => {
    expect(() => detach('<p data-vid="para0001">x</p>', "para0001", expandWith({}))).toThrow(
      HtmlOpError,
    );
  });
});
