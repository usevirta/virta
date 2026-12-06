import { afterEach, describe, expect, it } from "vitest";
import { refreshPseudoRules } from "../pseudo-rewrite";
import { runAction } from "./dispatch";
import { forceState } from "./force-state";

const RED = "rgb(255, 0, 0)";
const BLUE = "rgb(0, 0, 255)";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  // Classes left on <html> and <body> by forced ancestors.
  for (const element of [document.documentElement, document.body])
    for (const name of [...element.classList])
      if (name.startsWith("virta-force-")) element.classList.remove(name);
  // An empty page leaves the injected sheet empty.
  refreshPseudoRules(document);
});

function mount(html: string, css = ""): HTMLElement {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  cleanups.push(() => {
    style.remove();
    container.remove();
  });
  return container;
}

const colorOf = (element: Element | null | undefined) =>
  element ? getComputedStyle(element).color : null;

describe("forceState", () => {
  it("applies button:hover when the action targets the button", async () => {
    const root = mount(
      '<button data-vid="aaaaaaaa">Save</button><button>Cancel</button>',
      "button { color: rgb(0, 0, 255) } button:hover { color: rgb(255, 0, 0) }",
    );
    const [save, cancel] = root.querySelectorAll("button");
    expect(colorOf(save)).toBe(BLUE);

    const report = await runAction(document, {
      t: "forceState",
      target: { vid: "aaaaaaaa" },
      states: ["hover"],
    });
    expect(report).toEqual({ repairs: [], warnings: [] });
    expect(colorOf(save)).toBe(RED);
    expect(colorOf(cancel)).toBe(BLUE);
  });

  it("keeps the @media, @supports and @layer context of a rule", () => {
    const root = mount(
      "<a>in</a><b>out</b><i>supported</i><s>layered</s>",
      [
        "@media (min-width: 1px) { a:hover { color: rgb(255, 0, 0) } }",
        "@media (max-width: 1px) { b:hover { color: rgb(255, 0, 0) } }",
        "@supports (display: grid) { i:focus { color: rgb(255, 0, 0) } }",
        "@layer base { s:active { color: rgb(255, 0, 0) } }",
      ].join("\n"),
    );
    const [a, b, i, s] = ["a", "b", "i", "s"].map((tag) => root.querySelector(tag)!);
    forceState(a!, { states: ["hover"] });
    forceState(b!, { states: ["hover"] });
    forceState(i!, { states: ["focus"] });
    forceState(s!, { states: ["active"] });
    expect(colorOf(a)).toBe(RED);
    expect(colorOf(b)).not.toBe(RED);
    expect(colorOf(i)).toBe(RED);
    expect(colorOf(s)).toBe(RED);
  });

  it("handles the styles of open shadow roots, adopted sheets and :host", () => {
    const root = mount("<x-card></x-card>");
    const card = root.querySelector("x-card")!;
    const shadow = card.attachShadow({ mode: "open" });
    shadow.innerHTML =
      "<style>button:hover { color: rgb(255, 0, 0) } :host(:hover) { color: rgb(0, 0, 255) }</style>" +
      "<button>Go</button><span>Label</span>";
    const adopted = new CSSStyleSheet();
    adopted.replaceSync("span:focus-visible { color: rgb(255, 0, 0) }");
    shadow.adoptedStyleSheets = [adopted];
    const [button, span] = [shadow.querySelector("button")!, shadow.querySelector("span")!];

    forceState(button, { states: ["hover"] });
    forceState(span, { states: ["focus-visible"] });
    expect(colorOf(button)).toBe(RED);
    expect(colorOf(span)).toBe(RED);
    // The host is a flat-tree ancestor of the hovered button.
    expect(colorOf(card)).toBe(BLUE);
    expect(shadow.adoptedStyleSheets[0]).toBe(adopted);
  });

  it("applies .card:hover .title when forcing hover on the card or inside it", () => {
    const root = mount(
      '<div class="card"><h2 class="title">T</h2><button>Go</button></div>' +
        '<div class="card"><h2 class="title">U</h2><button>Go</button></div>',
      ".card:hover .title { color: rgb(255, 0, 0) }",
    );
    const [first, second] = root.querySelectorAll(".card");
    forceState(first!, { states: ["hover"] });
    expect(colorOf(first?.querySelector(".title"))).toBe(RED);
    expect(colorOf(second?.querySelector(".title"))).not.toBe(RED);
    // Hovering a descendant hovers its ancestors too.
    forceState(second!.querySelector("button")!, { states: ["hover"] });
    expect(colorOf(second?.querySelector(".title"))).toBe(RED);
  });

  it("handles nested rules below a pseudo-class", () => {
    const root = mount(
      '<div class="card"><p class="title">T</p></div>',
      ".card { &:hover { color: rgb(255, 0, 0); & .title { color: rgb(0, 0, 255) } } }",
    );
    const card = root.querySelector(".card")!;
    forceState(card, { states: ["hover"] });
    expect(colorOf(card)).toBe(RED);
    expect(colorOf(card.querySelector(".title"))).toBe(BLUE);
  });

  it("leaves elements that are not forced alone with :not(), :is() and :where()", () => {
    const root = mount(
      '<nav class="nav"><a class="active">A</a><a class="plain">B</a><a class="target">C</a></nav>' +
        '<p class="x keep">X</p><p class="y">Y</p><span class="z">Z</span>',
      [
        ".nav a:not(:hover) { opacity: 0.5 }",
        ".nav a.active { opacity: 1 }",
        ":is(:hover, .x) { color: rgb(255, 0, 0) }",
        ".keep { color: rgb(0, 0, 255) }",
        ":where(:focus) { color: rgb(255, 0, 0) }",
        "span { color: rgb(0, 0, 255) }",
      ].join("\n"),
    );
    const [active, plain, target] = Array.from(root.querySelectorAll("a"));
    const [keep, y] = Array.from(root.querySelectorAll("p"));
    forceState(target!, { states: ["hover"] });
    forceState(y!, { states: ["hover", "focus"] });
    forceState(root.querySelector("span")!, { states: ["focus"] });
    // The negated rule is not copied: no element gains it from the copy's cascade position.
    expect(getComputedStyle(active!).opacity).toBe("1");
    expect(getComputedStyle(plain!).opacity).toBe("0.5");
    // `.x` alone does not match the copy, which would come after `.keep`.
    expect(colorOf(keep)).toBe(BLUE);
    expect(colorOf(y)).toBe(RED);
    // `:where()` keeps its zero specificity.
    expect(colorOf(root.querySelector("span"))).toBe(BLUE);
  });

  it("copies the declarations nested below a state", () => {
    const root = mount(
      '<button class="btn">Go</button><div class="a"><b class="b">B</b></div>',
      [
        ".btn:hover { @media (min-width: 1px) { color: rgb(255, 0, 0) } }",
        ".a:hover { & .b { color: rgb(0, 0, 255) } background-color: rgb(255, 0, 0) }",
      ].join("\n"),
    );
    const button = root.querySelector("button")!;
    const a = root.querySelector(".a")!;
    forceState(button, { states: ["hover"] });
    forceState(a, { states: ["hover"] });
    expect(colorOf(button)).toBe(RED);
    expect(colorOf(a.querySelector(".b"))).toBe(BLUE);
    expect(getComputedStyle(a).backgroundColor).toBe(RED);
  });

  it("keeps the layer order of the copies", () => {
    const root = mount(
      '<p class="b u">named</p><p class="c u">anonymous</p>',
      [
        "@layer base, utilities;",
        "@layer utilities { .u { color: rgb(0, 0, 255) } }",
        "@layer base { .b:hover { color: rgb(255, 0, 0) } }",
        "@layer { .c:hover { color: rgb(255, 0, 0) } }",
        "@layer late { .u { color: rgb(0, 0, 255) } }",
      ].join("\n"),
    );
    const [named, anonymous] = Array.from(root.querySelectorAll("p"));
    forceState(named!, { states: ["hover"] });
    forceState(anonymous!, { states: ["hover"] });
    expect(colorOf(named)).toBe(BLUE);
    // Copied as a new anonymous layer, the rule would beat the later `late` layer.
    expect(colorOf(anonymous)).toBe(BLUE);
  });

  it("sets focus-within on the ancestors of a forced focus", () => {
    const root = mount(
      '<form><label><input data-vid="bbbbbbbb"></label></form>',
      "form:focus-within { color: rgb(255, 0, 0) } input:focus { color: rgb(0, 0, 255) }",
    );
    const input = root.querySelector("input")!;
    forceState(input, { states: ["focus-visible"] });
    expect(colorOf(root.querySelector("form"))).toBe(RED);
    expect(colorOf(input)).toBe(BLUE);
    expect(input.classList).toContain("virta-force-focus-visible");
    expect(document.activeElement).not.toBe(input);
  });

  it("rewrites the rules again after a sheet changed", () => {
    const root = mount("<button>Go</button>", "button:hover { color: rgb(255, 0, 0) }");
    const button = root.querySelector("button")!;
    forceState(button, { states: ["hover"] });
    expect(colorOf(button)).toBe(RED);
    const style = document.head.lastElementChild as HTMLStyleElement;
    style.textContent = "button:hover { color: rgb(0, 0, 255) }";
    refreshPseudoRules(document);
    expect(colorOf(button)).toBe(BLUE);
  });
});
