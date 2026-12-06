import { describe, expect, it } from "vitest";
import {
  formatPropValue,
  parsePlaceholders,
  parsePropValue,
  parseVariantValue,
  readPropValues,
} from "./props";
import { isSafeStyleValue, isSafeUrl, isSafeUrlList } from "./sanitize";
import { assignSlots } from "./slots";
import type { Diagnostic } from "./diagnostics";
import type { SlotNodeAdapter } from "./slots";

describe("parsePropValue", () => {
  it.each([
    [{ name: "s", type: "string" as const }, null, null],
    [{ name: "s", type: "string" as const, default: "d" }, null, "d"],
    [{ name: "s", type: "string" as const, default: "d" }, "v", "v"],
    [{ name: "b", type: "boolean" as const }, null, false],
    [{ name: "b", type: "boolean" as const, default: true }, null, true],
    [{ name: "b", type: "boolean" as const }, "", true],
    [{ name: "b", type: "boolean" as const }, "false", false],
    [{ name: "n", type: "number" as const }, "1.5", 1.5],
    [{ name: "n", type: "number" as const, default: 2 }, "abc", 2],
    [{ name: "n", type: "number" as const }, "", null],
    [{ name: "n", type: "number" as const }, "Infinity", null],
    [{ name: "e", type: "enum" as const, options: ["a", "b"] }, "b", "b"],
    [{ name: "e", type: "enum" as const, options: ["a", "b"], default: "b" }, "z", "b"],
    [{ name: "e", type: "enum" as const, options: ["a", "b"] }, "z", "a"],
    [{ name: "t", type: "token" as const }, "--color-primary", "--color-primary"],
    [{ name: "t", type: "token" as const }, "red;x", null],
    [{ name: "a", type: "asset" as const }, "asset://x", "asset://x"],
  ])("%o with %o", (def, raw, expected) => {
    expect(parsePropValue(def, raw)).toBe(expected);
  });

  it("falls back to the first variant value", () => {
    expect(parseVariantValue({ name: "size", values: ["md", "lg"] }, "lg")).toBe("lg");
    expect(parseVariantValue({ name: "size", values: ["md", "lg"] }, "xl")).toBe("md");
    expect(parseVariantValue({ name: "size", values: ["md", "lg"] }, null)).toBe("md");
  });

  it("ignores values over the length limit", () => {
    const diagnostics: Diagnostic[] = [];
    const values = readPropValues(
      { props: [{ name: "s", type: "string", default: "d" }], variants: [] },
      () => "x".repeat(20_000),
      (d) => diagnostics.push(d),
      "v-x",
    );
    expect(values.get("s")).toBe("d");
    expect(diagnostics.map((d) => d.code)).toEqual(["prop_too_long"]);
  });

  it("formats values", () => {
    expect(formatPropValue(null)).toBe("");
    expect(formatPropValue(true)).toBe("true");
    expect(formatPropValue(0.1 + 0.2)).toBe("0.30000000000000004");
  });
});

describe("parsePlaceholders", () => {
  it("splits literal text and known names, no expressions", () => {
    const report = () => undefined;
    expect(parsePlaceholders("a {{ x }}b{{y}}", new Set(["x", "y"]), report, "v-t")).toEqual([
      "a ",
      { name: "x" },
      "b",
      { name: "y" },
    ]);
    expect(parsePlaceholders("{{x + 1}}", new Set(["x"]), report, "v-t")).toEqual(["{{x + 1}}"]);
    expect(parsePlaceholders("{{{x}}}", new Set(["x"]), report, "v-t")).toEqual([
      "{",
      { name: "x" },
      "}",
    ]);
  });
});

describe("sanitize", () => {
  it.each([
    ["https://a.test/x", true],
    ["/relative?q", true],
    ["#frag", true],
    ["asset://0b6d", true],
    ["mailto:a@b.c", true],
    ["data:image/png;base64,AAAA", true],
    ["javascript:alert(1)", false],
    ["  JaVa\nScRiPt:alert(1)", false],
    ["vbscript:x", false],
    ["data:text/html,<script>", false],
    ["data:image/svg+xml,<svg>", false],
  ])("url %s -> %s", (url, safe) => {
    expect(isSafeUrl(url)).toBe(safe);
  });

  it("checks every URL of srcset and ping", () => {
    expect(isSafeUrlList("srcset", "a.png 1x, b.png 2x")).toBe(true);
    expect(isSafeUrlList("srcset", "a.png 1x, javascript:x 2x")).toBe(false);
    expect(isSafeUrlList("ping", "https://a https://b")).toBe(true);
    expect(isSafeUrlList("ping", "https://a javascript:x")).toBe(false);
  });

  it("keeps style values to one declaration value", () => {
    expect(isSafeStyleValue("rgb(1 2 3)")).toBe(true);
    expect(isSafeStyleValue("var(--x)")).toBe(true);
    expect(isSafeStyleValue("red; color: blue")).toBe(false);
    expect(isSafeStyleValue("url(https://x)")).toBe(false);
    expect(isSafeStyleValue("a/*")).toBe(false);
  });
});

describe("assignSlots", () => {
  type Fake = { slot: string | null; content: boolean; id: string };
  const adapter: SlotNodeAdapter<Fake> = {
    slotAttribute: (node) => node.slot,
    hasContent: (node) => node.content,
  };
  const node = (id: string, slot: string | null, content = true): Fake => ({ id, slot, content });

  it("assigns named, default and unknown children, ignoring blank-only slots", () => {
    const children = [
      node("ws1", null, false),
      node("a", "label"),
      node("b", null),
      node("c", "zzz"),
      node("d", ""),
    ];
    const result = assignSlots(children, ["label", ""], adapter);
    expect(result.assigned.get("label")?.map((n) => n.id)).toEqual(["a"]);
    expect(result.assigned.get("")?.map((n) => n.id)).toEqual(["ws1", "b", "d"]);
    expect(result.unassigned.map((n) => n.id)).toEqual(["c"]);

    const blank = assignSlots([node("ws", null, false)], [""], adapter);
    expect(blank.assigned.size).toBe(0);
    expect(blank.unassigned.map((n) => n.id)).toEqual(["ws"]);
  });
});

describe("readPropValues length cap", () => {
  it("applies to defaults, enum options and variant values too", () => {
    const long = "x".repeat(20_000);
    const diagnostics: Diagnostic[] = [];
    const values = readPropValues(
      {
        props: [
          { name: "s", type: "string", default: long },
          { name: "e", type: "enum", options: [long] },
          { name: "ok", type: "string", default: "fine" },
        ],
        variants: [{ name: "v", values: [long] }],
      },
      () => null,
      (d) => diagnostics.push(d),
      "v-x",
    );
    expect([values.get("s"), values.get("e"), values.get("v"), values.get("ok")]).toEqual([
      null,
      null,
      null,
      "fine",
    ]);
    expect(diagnostics.map((d) => d.code)).toEqual([
      "prop_too_long",
      "prop_too_long",
      "prop_too_long",
    ]);
  });
});
