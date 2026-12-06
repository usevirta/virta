import { afterEach, describe, expect, it } from "vitest";
import { defineComponents, getInstanceHost } from "./define";
import { compileComponents } from "./definition";
import { expandHtml } from "./expand";
import { COMPONENT_STYLE_ATTRIBUTE } from "./styles";
import type { ComponentDefinitionInput } from "./definition";

let counter = 0;
/** Custom element names cannot be redefined: every test uses fresh tags. */
function uniqueTag(base: string): string {
  counter++;
  return `v-s${counter}-${base}`;
}

const cleanup: Element[] = [];
afterEach(() => {
  for (const element of cleanup.splice(0)) element.remove();
});

function mount(html: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  cleanup.push(container);
  return container;
}

function addDocumentStyle(css: string): void {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  cleanup.push(style);
}

function badge(
  tag: string,
  encapsulation: "light" | "shadow",
  css: string,
): ComponentDefinitionInput {
  return {
    tag,
    encapsulation,
    variants: [{ name: "size", values: ["md", "lg"] }],
    slots: [{ name: "" }],
    css,
    template: '<span class="b"><slot></slot></span>',
  };
}

function inner(host: Element): HTMLElement {
  return (host.shadowRoot ?? host).querySelector(".b")!;
}

describe("shadow encapsulation", () => {
  it("renders in a shadow root with native slots; light children stay page nodes", () => {
    const tag = uniqueTag("badge");
    defineComponents([badge(tag, "shadow", "")]);
    const host = mount(`<${tag}><em>x</em></${tag}>`).firstElementChild!;
    const slot = host.shadowRoot!.querySelector("slot")!;
    expect(slot.assignedElements()).toEqual([host.querySelector("em")]);
    expect(host.children.length).toBe(1);
    expect(getInstanceHost(slot)).toBe(host);
  });

  it("lets token custom properties pierce the shadow root", () => {
    const tag = uniqueTag("badge");
    addDocumentStyle(":root { --s-test-color: rgb(4, 5, 6); }");
    defineComponents([badge(tag, "shadow", ".b { color: var(--s-test-color); }")]);
    const host = mount(`<${tag}>x</${tag}>`).firstElementChild!;
    expect(getComputedStyle(inner(host)).color).toBe("rgb(4, 5, 6)");
  });

  it("shares one constructable stylesheet across instances", () => {
    const tag = uniqueTag("badge");
    defineComponents([badge(tag, "shadow", ".b { color: red; }")]);
    const [a, b] = Array.from(mount(`<${tag}></${tag}><${tag}></${tag}>`).children);
    expect(a!.shadowRoot!.adoptedStyleSheets).toHaveLength(1);
    expect(a!.shadowRoot!.adoptedStyleSheets[0]).toBe(b!.shadowRoot!.adoptedStyleSheets[0]);
    expect(a!.shadowRoot!.querySelector("style")).toBeNull();
  });

  it("switches style with the variant attribute via :host()", () => {
    const tag = uniqueTag("badge");
    defineComponents([
      badge(
        tag,
        "shadow",
        ".b { width: 10px; display: block; } :host([size=lg]) .b { width: 20px; }",
      ),
    ]);
    const host = mount(`<${tag}></${tag}>`).firstElementChild!;
    expect(getComputedStyle(inner(host)).width).toBe("10px");
    host.setAttribute("size", "lg");
    expect(getComputedStyle(inner(host)).width).toBe("20px");
  });

  it("reuses a declarative shadow root produced by expandHtml", () => {
    const tag = uniqueTag("badge");
    const definition: ComponentDefinitionInput = {
      ...badge(tag, "shadow", ".b { color: red; }"),
      props: [{ name: "label", type: "string", default: "static" }],
      template: '<span class="b">{{label}}<slot></slot></span>',
    };
    const html = expandHtml(`<${tag}>x</${tag}>`, compileComponents([definition]).components).html;
    const container = document.createElement("div");
    container.setHTMLUnsafe(html);
    document.body.append(container);
    cleanup.push(container);
    const host = container.firstElementChild!;
    const root = host.shadowRoot!;
    expect(root.querySelector(".b")!.textContent).toBe("static");
    defineComponents([definition]);
    host.setAttribute("label", "live");
    expect(host.shadowRoot).toBe(root);
    expect(root.querySelectorAll(".b")).toHaveLength(1);
    expect(root.querySelector(".b")!.textContent).toBe("live");
  });

  it("installs light component CSS inside the shadow root that uses it, once per root", () => {
    const shell = uniqueTag("shell");
    const chip = uniqueTag("chip");
    defineComponents([
      {
        tag: shell,
        encapsulation: "shadow",
        variants: [{ name: "size", values: ["md", "lg"] }],
        css: ":host { display: block; }",
        template: `<${chip}></${chip}><${chip}></${chip}>`,
      },
      { tag: chip, css: ".c { color: rgb(7, 8, 9); }", template: '<span class="c">c</span>' },
    ]);
    const [first, second] = Array.from(
      mount(`<${shell}></${shell}><${shell}></${shell}>`).children,
    );
    const root = first!.shadowRoot!;
    expect(getComputedStyle(root.querySelector(".c")!).color).toBe("rgb(7, 8, 9)");
    expect(root.adoptedStyleSheets).toHaveLength(2);
    // The second shell has its own root: it gets the (shared) light sheet too.
    expect(second!.shadowRoot!.adoptedStyleSheets[1]).toBe(root.adoptedStyleSheets[1]);
    expect(getComputedStyle(second!.shadowRoot!.querySelector(".c")!).color).toBe("rgb(7, 8, 9)");
    // Re-rendering the shell keeps the light component's sheet.
    const before = root.querySelector(".c");
    first!.setAttribute("size", "lg");
    expect(root.querySelector(".c")).not.toBe(before);
    expect(root.adoptedStyleSheets).toHaveLength(2);
    expect(getComputedStyle(root.querySelector(".c")!).color).toBe("rgb(7, 8, 9)");
    expect(document.querySelector(`style[${COMPONENT_STYLE_ATTRIBUTE}="${chip}"]`)).toBeNull();
  });
});

describe("light encapsulation styles", () => {
  it("injects the component CSS once for N instances", () => {
    const tag = uniqueTag("badge");
    defineComponents([badge(tag, "light", ".b { color: red; }")]);
    mount(`<${tag}></${tag}>`.repeat(5));
    mount(`<${tag}></${tag}>`);
    const styles = document.querySelectorAll(`style[${COMPONENT_STYLE_ATTRIBUTE}="${tag}"]`);
    expect(styles).toHaveLength(1);
    cleanup.push(styles[0]!);
  });

  it("places component CSS before page CSS so the page wins", () => {
    const tag = uniqueTag("badge");
    addDocumentStyle(`${tag} .b { color: rgb(0, 0, 9); }`);
    defineComponents([badge(tag, "light", `${tag} .b { color: rgb(9, 0, 0); }`)]);
    const host = mount(`<${tag}></${tag}>`).firstElementChild!;
    cleanup.push(document.querySelector(`style[${COMPONENT_STYLE_ATTRIBUTE}="${tag}"]`)!);
    expect(getComputedStyle(inner(host)).color).toBe("rgb(0, 0, 9)");
  });

  it.each([
    ["tag selector", (tag: string) => `${tag}[size=lg] .b { width: 20px; }`],
    [":host selector", () => ":host([size=lg]) .b { width: 20px; }"],
  ])("switches style with the variant attribute (%s)", (_label, variantRule) => {
    const tag = uniqueTag("badge");
    defineComponents([
      badge(tag, "light", `.b { display: block; width: 10px; } ${variantRule(tag)}`),
    ]);
    const host = mount(`<${tag}></${tag}>`).firstElementChild!;
    cleanup.push(document.querySelector(`style[${COMPONENT_STYLE_ATTRIBUTE}="${tag}"]`)!);
    expect(getComputedStyle(inner(host)).width).toBe("10px");
    host.setAttribute("size", "lg");
    expect(getComputedStyle(inner(host)).width).toBe("20px");
  });
});
