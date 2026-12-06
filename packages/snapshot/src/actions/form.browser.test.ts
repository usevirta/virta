import { afterEach, describe, expect, it } from "vitest";
import { check } from "./check";
import { select } from "./select";
import { setValue } from "./set-value";
import { submit } from "./submit";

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

function get<T extends Element = HTMLInputElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing ${selector}`);
  return element;
}

function record(target: EventTarget, types: string[]): string[] {
  const log: string[] = [];
  for (const type of types) target.addEventListener(type, () => log.push(type));
  return log;
}

describe("check", () => {
  it("checks a checkbox with click, input and change and updates :checked", () => {
    mount('<input id="c" type="checkbox">');
    const log = record(get("#c"), ["click", "input", "change"]);
    check(get("#c"), { checked: true });
    expect(log).toEqual(["click", "input", "change"]);
    expect(get("#c").matches(":checked")).toBe(true);
    check(get("#c"), { checked: false });
    expect(get("#c").matches(":checked")).toBe(false);
  });

  it("does nothing when the state already matches", () => {
    mount('<input id="c" type="checkbox" checked>');
    const log = record(get("#c"), ["click", "change"]);
    check(get("#c"), { checked: true });
    expect(log).toEqual([]);
  });

  it("checks through a label and unchecks a radio directly", () => {
    mount('<label id="l"><input id="r" type="radio" name="g"> One</label>');
    check(get("#l"), { checked: true });
    expect(get("#r").checked).toBe(true);
    const log = record(get("#r"), ["change"]);
    check(get("#r"), { checked: false });
    expect(get("#r").checked).toBe(false);
    expect(log).toEqual(["change"]);
  });

  it("respects a cancelled click and reports it", () => {
    mount('<input id="c" type="checkbox">');
    get("#c").addEventListener("click", (e) => e.preventDefault());
    expect(() => check(get("#c"), { checked: true })).toThrow(/cancelled/);
    expect(get("#c").matches(":checked")).toBe(false);
  });

  it("refuses a disabled checkbox", () => {
    mount('<input id="c" type="checkbox" disabled>');
    expect(() => check(get("#c"), { checked: true })).toThrow(/disabled/);
  });

  it("clicks custom controls whose aria-checked differs", () => {
    mount('<div id="s" role="switch" aria-checked="false"></div>');
    get("#s").addEventListener("click", (e) => {
      const el = e.currentTarget as HTMLElement;
      el.setAttribute("aria-checked", String(el.getAttribute("aria-checked") !== "true"));
    });
    check(get("#s"), { checked: true });
    check(get("#s"), { checked: true });
    expect(get("#s").getAttribute("aria-checked")).toBe("true");
  });
});

describe("select", () => {
  it("selects several values of a multiple select and fires input then change", () => {
    mount(
      '<select id="s" multiple><option value="a">A</option><option value="b" selected>B</option><option value="c">C</option></select>',
    );
    const log = record(get("#s"), ["input", "change"]);
    select(get<HTMLSelectElement>("#s"), { values: ["a", "c"] });
    expect([...get<HTMLSelectElement>("#s").selectedOptions].map((o) => o.value)).toEqual([
      "a",
      "c",
    ]);
    expect(log).toEqual(["input", "change"]);
  });

  it("rejects unknown values and several values on a single select", () => {
    mount('<select id="s"><option value="a">A</option><option value="b">B</option></select>');
    expect(() => select(get("#s"), { values: ["z"] })).toThrow(/no option/);
    expect(() => select(get("#s"), { values: ["a", "b"] })).toThrow(/single-choice/);
    select(get("#s"), { values: ["b"] });
    expect(get<HTMLSelectElement>("#s").value).toBe("b");
  });
});

describe("setValue", () => {
  it.each([
    ["range", "70"],
    ["color", "#ff8800"],
    ["date", "2026-12-06"],
  ])("sets a %s input and fires input then change", (kind, value) => {
    mount(`<input id="i" type="${kind}">`);
    const seen: string[] = [];
    for (const t of ["input", "change"])
      get("#i").addEventListener(t, () => seen.push(`${t}:${get("#i").value}`));
    setValue(get("#i"), { value });
    expect(seen).toEqual([`input:${value}`, `change:${value}`]);
  });

  it("fails on elements without a value", () => {
    mount('<div id="d"></div>');
    expect(() => setValue(get("#d"), { value: "1" })).toThrow(/no value/);
  });
});

describe("submit", () => {
  it("requests submission with the button as submitter", () => {
    mount('<form id="f"><input required id="i" value="x"><button id="b">Send</button></form>');
    let submitter: HTMLElement | null = null;
    get("#f").addEventListener("submit", (e) => {
      e.preventDefault();
      submitter = e.submitter;
    });
    submit(get("#b"));
    expect(submitter).toBe(get("#b"));
  });

  it("finds the form from any element inside it and validates first", () => {
    mount('<form id="f"><input id="i" required></form>');
    const log = record(get("#f"), ["submit"]);
    get("#f").addEventListener("submit", (e) => e.preventDefault());
    submit(get("#i"));
    expect(log).toEqual([]);
    get("#i").value = "ok";
    submit(get("#i"));
    expect(log).toEqual(["submit"]);
  });

  it("works when a control named requestSubmit shadows the method", () => {
    mount('<form id="f"><input name="requestSubmit" value="x"><button id="b">Send</button></form>');
    const log = record(get("#f"), ["submit"]);
    get("#f").addEventListener("submit", (e) => e.preventDefault());
    submit(get("#b"));
    expect(log).toEqual(["submit"]);
  });

  it("fails without a form", () => {
    mount('<button id="b">Send</button>');
    expect(() => submit(get("#b"))).toThrow(/no form/);
  });
});
