import { afterEach, describe, expect, it } from "vitest";
import { defineComponents, getInstanceHost } from "./define";
import { compileComponents } from "./definition";
import { deriveVid, expandHtml, PART_ATTRIBUTE } from "./expand";
import type { ComponentDefinitionInput } from "./definition";
import type { Diagnostic } from "./diagnostics";

let counter = 0;
/** Custom element names cannot be redefined: every test uses fresh tags. */
function uniqueTag(base: string): string {
  counter++;
  return `v-t${counter}-${base}`;
}

const mounted: Element[] = [];
afterEach(() => {
  for (const element of mounted.splice(0)) element.remove();
});

function mount(html: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  mounted.push(container);
  return container;
}

function buttonDefinition(tag: string): ComponentDefinitionInput {
  return {
    tag,
    props: [{ name: "label", type: "string", default: "Send" }],
    variants: [{ name: "size", values: ["md", "lg"] }],
    slots: [{ name: "icon" }, { name: "" }],
    template:
      '<button data-vid="t0000001" class="btn btn-{{size}}"><slot name="icon"><i>*</i></slot><span data-vid="t0000002">{{label}}</span><slot></slot></button>',
  };
}

describe("defineComponents (light DOM)", () => {
  it("fills named and default slots and falls back when empty", () => {
    const tag = uniqueTag("button");
    expect(defineComponents([buttonDefinition(tag)]).defined).toEqual([tag]);
    const root = mount(`<${tag} label="Go"><b slot="icon">!</b>tail</${tag}><${tag}></${tag}>`);
    const [filled, empty] = Array.from(root.children);
    expect(filled!.querySelector("button")!.innerHTML).toBe(
      `<b slot="icon">!</b><span ${PART_ATTRIBUTE}="t0000002">Go</span>tail`,
    );
    expect(empty!.querySelector("button")!.innerHTML).toBe(
      `<i ${PART_ATTRIBUTE}="">*</i><span ${PART_ATTRIBUTE}="t0000002">Send</span>`,
    );
  });

  it("re-renders on attribute change and keeps slotted children's identity", () => {
    const tag = uniqueTag("button");
    defineComponents([buttonDefinition(tag)]);
    const root = mount(`<${tag} data-vid="a8f2k1m4"><b slot="icon">!</b><em>x</em></${tag}>`);
    const host = root.firstElementChild as HTMLElement;
    const icon = host.querySelector("b")!;
    const em = host.querySelector("em")!;
    const before = host.querySelector("button")!;
    host.setAttribute("size", "lg");
    host.setAttribute("label", "Next");
    const after = host.querySelector("button")!;
    expect(after).not.toBe(before);
    expect(after.className).toBe("btn btn-lg");
    expect(after.querySelector("span")!.textContent).toBe("Next");
    expect(host.querySelector("b")).toBe(icon);
    expect(host.querySelector("em")).toBe(em);
    expect(after.getAttribute("data-vid")).toBe(deriveVid("a8f2k1m4", "t0000001"));
  });

  it("places light children added after expansion on the next render", () => {
    const tag = uniqueTag("button");
    defineComponents([buttonDefinition(tag)]);
    const host = mount(`<${tag}></${tag}>`).firstElementChild as HTMLElement;
    const added = document.createElement("u");
    host.querySelector("button")!.append(added);
    host.setAttribute("label", "x");
    // Added inside the internals, it is light content of the default slot (after the label).
    expect(host.querySelector("button > span + u")).toBe(added);
  });

  it("tells internal nodes from page nodes", () => {
    const tag = uniqueTag("button");
    defineComponents([buttonDefinition(tag)]);
    const host = mount(`<${tag}><em>x</em></${tag}>`).firstElementChild as HTMLElement;
    const internal = host.querySelector("span")!;
    expect(getInstanceHost(internal)).toBe(host);
    expect(getInstanceHost(internal.firstChild!)).toBe(host);
    expect(getInstanceHost(host.querySelector("em")!)).toBeNull();
    expect(internal.hasAttribute(PART_ATTRIBUTE)).toBe(true);
    expect(host.querySelector("em")!.hasAttribute(PART_ATTRIBUTE)).toBe(false);
  });

  it("applies page CSS inside the component", () => {
    const tag = uniqueTag("button");
    defineComponents([buttonDefinition(tag)]);
    const style = document.createElement("style");
    style.textContent = `${tag} .btn span { color: rgb(1, 2, 3); }`;
    document.head.append(style);
    try {
      const host = mount(`<${tag}></${tag}>`).firstElementChild!;
      expect(getComputedStyle(host.querySelector("span")!).color).toBe("rgb(1, 2, 3)");
    } finally {
      style.remove();
    }
  });

  it("produces the same markup as expandHtml", () => {
    const button = uniqueTag("button");
    const card = uniqueTag("card");
    const definitions: ComponentDefinitionInput[] = [
      buttonDefinition(button),
      {
        tag: card,
        slots: [{ name: "" }],
        template: `<section data-vid="c0000001"><${button} data-vid="c0000002" size="lg"><b slot="icon">i</b></${button}><slot></slot></section>`,
      },
    ];
    defineComponents(definitions);
    const source = `<${card} data-vid="h0000001"><p data-vid="p0000001">x</p><${button} label="In">y</${button}></${card}>`;
    const root = mount(source);
    const expected = expandHtml(source, compileComponents(definitions).components).html;
    expect(root.innerHTML).toBe(expected);
  });

  it("nests components and stops cycles with a diagnostic", () => {
    const a = uniqueTag("a");
    const b = uniqueTag("b");
    const diagnostics: Diagnostic[] = [];
    defineComponents(
      [
        { tag: a, template: `<${b}></${b}>` },
        { tag: b, template: `<div><${a}></${a}></div>` },
      ],
      { onDiagnostic: (d) => diagnostics.push(d) },
    );
    const root = mount(`<${a}></${a}>`);
    expect(root.innerHTML).toBe(
      `<${a}><${b} ${PART_ATTRIBUTE}=""><div ${PART_ATTRIBUTE}=""><${a} ${PART_ATTRIBUTE}=""></${a}></div></${b}></${a}>`,
    );
    expect(diagnostics.map((d) => d.code)).toEqual(["cycle"]);
  });

  it("runs the setup hook on connect and reports its errors", () => {
    const ok = uniqueTag("ok");
    const bad = uniqueTag("bad");
    const diagnostics: Diagnostic[] = [];
    const calls: string[] = [];
    defineComponents(
      [
        { tag: ok, template: "<span>x</span>" },
        { tag: bad, template: "<span>y</span>" },
      ],
      {
        onDiagnostic: (d) => diagnostics.push(d),
        setup: {
          [ok]: (element) => {
            calls.push(`setup:${element.querySelector("span")!.textContent}`);
            return () => calls.push("cleanup");
          },
          [bad]: () => {
            throw new Error("boom");
          },
        },
      },
    );
    const root = mount(`<${ok}></${ok}><${bad}></${bad}>`);
    root.firstElementChild!.remove();
    expect(calls).toEqual(["setup:x", "cleanup"]);
    expect(diagnostics).toEqual([{ code: "setup_error", tag: bad, message: "boom" }]);
  });

  it("does not execute scripts or handlers from templates and props", () => {
    const tag = uniqueTag("safe");
    const flag = "__virtaComponentsPwned";
    defineComponents([
      {
        tag,
        props: [{ name: "href", type: "string" }],
        template: `<img src="x" onerror="window.${flag}=1"><script>window.${flag}=1</script><a href="{{href}}">a</a>`,
      },
    ]);
    const host = mount(`<${tag} href="javascript:window.${flag}=1"></${tag}>`).firstElementChild!;
    host.querySelector("a")?.click();
    expect((window as unknown as Record<string, unknown>)[flag]).toBeUndefined();
    expect(host.querySelector("script")).toBeNull();
    expect(host.querySelector("a")!.hasAttribute("href")).toBe(false);
  });

  it("reports tags that are already registered", () => {
    const tag = uniqueTag("dup");
    defineComponents([{ tag, template: "" }]);
    const again = defineComponents([{ tag, template: "" }]);
    expect(again.defined).toEqual([]);
    expect(again.diagnostics.map((d) => d.code)).toEqual(["already_defined"]);
  });
});

describe("defineComponents (robustness)", () => {
  it("does not report a cycle for page-nested wrappers forwarding their slot", () => {
    const wrap = uniqueTag("wrap");
    const inner = uniqueTag("inner");
    const diagnostics: Diagnostic[] = [];
    defineComponents(
      [
        { tag: wrap, slots: [{ name: "" }], template: `<${inner}><slot></slot></${inner}>` },
        { tag: inner, slots: [{ name: "" }], template: "<div><slot></slot></div>" },
      ],
      { onDiagnostic: (d) => diagnostics.push(d), markers: false },
    );
    const root = mount(`<${wrap}><${wrap}>x</${wrap}></${wrap}>`);
    expect(diagnostics).toEqual([]);
    expect(root.innerHTML).toBe(
      `<${wrap}><${inner}><div><${wrap}><${inner}><div>x</div></${inner}></${wrap}></div></${inner}></${wrap}>`,
    );
  });

  it("keeps children of a slot inside an unused fallback for later renders", () => {
    const tag = uniqueTag("nested-slot");
    defineComponents([
      {
        tag,
        props: [{ name: "p", type: "string" }],
        slots: [{ name: "a" }, { name: "b" }],
        template: '<div><slot name="a"><slot name="b"></slot></slot></div>',
      },
    ]);
    const host = document.createElement(tag);
    const a = document.createElement("i");
    a.slot = "a";
    const b = document.createElement("b");
    b.slot = "b";
    host.append(a, b);
    mount("").append(host);
    // Slot "a" has content, so its fallback (slot "b") does not render.
    expect(host.querySelector("div")!.firstChild).toBe(a);
    expect(b.isConnected).toBe(false);
    a.remove();
    host.setAttribute("p", "1");
    expect(host.querySelector("div")!.firstChild).toBe(b);
  });

  it("checks the budget again when an expanded instance reconnects", () => {
    const outer = uniqueTag("outer");
    const heavy = uniqueTag("heavy");
    const diagnostics: Diagnostic[] = [];
    defineComponents(
      [
        { tag: heavy, template: "<i></i>".repeat(9000) },
        {
          tag: outer,
          props: [{ name: "p", type: "string" }],
          template: `<${heavy}></${heavy}>`.repeat(11),
        },
      ],
      { onDiagnostic: (d) => diagnostics.push(d) },
    );
    const host = mount(`<${outer}></${outer}>`).firstElementChild!;
    const saved = host.querySelector(heavy)!;
    expect(saved.childElementCount).toBe(9000);
    saved.remove();
    // Re-render: eleven fresh instances use the budget the saved one gave back.
    host.setAttribute("p", "1");
    expect(diagnostics).toEqual([]);
    mount("").append(saved);
    expect(diagnostics.map((d) => d.code)).toEqual(["budget_exceeded"]);
    expect(saved.childElementCount).toBe(0);
  });

  it("cleans up once when setup removes its own host", () => {
    const tag = uniqueTag("self-remove");
    const calls: string[] = [];
    defineComponents([{ tag, template: "<span>x</span>" }], {
      setup: {
        [tag]: (element) => {
          calls.push("setup");
          element.remove();
          return () => calls.push("cleanup");
        },
      },
    });
    const root = mount(`<${tag}></${tag}>`);
    expect(root.children).toHaveLength(0);
    expect(calls).toEqual(["setup", "cleanup"]);
  });

  it("cleans up a stale setup result when setup moves its own host", () => {
    const tag = uniqueTag("self-move");
    const calls: string[] = [];
    let moved = false;
    let run = 0;
    defineComponents([{ tag, template: "<span>x</span>" }], {
      setup: {
        [tag]: (element) => {
          const id = ++run;
          calls.push(`setup${id}`);
          if (!moved) {
            moved = true;
            mount("").append(element);
          }
          return () => calls.push(`cleanup${id}`);
        },
      },
    });
    mount(`<${tag}></${tag}>`);
    const host = document.querySelector(tag)!;
    // The nested reconnect stored its cleanup; the outer, stale result was cleaned up at once.
    expect(calls).toEqual(["setup1", "setup2", "cleanup1"]);
    host.remove();
    expect(calls).toEqual(["setup1", "setup2", "cleanup1", "cleanup2"]);
  });
});
