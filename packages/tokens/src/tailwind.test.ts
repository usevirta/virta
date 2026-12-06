import { describe, expect, it } from "vitest";
import { generateTailwindTheme } from "./tailwind";
import { buildCollection, tokenSetOf } from "./test-utils";

describe("generateTailwindTheme", () => {
  it("maps colors, spacing and radius to their namespaces as var() references", () => {
    const { collection } = buildCollection(
      "Theme",
      ["light", "dark"],
      [
        {
          name: "color/brand/primary",
          type: "color",
          values: { light: "#2a5bd7", dark: "#6d93ff" },
        },
        {
          name: "spacing/md",
          type: "number",
          values: { light: 16, dark: 16 },
          scopes: ["spacing"],
        },
        { name: "radius/lg", type: "number", values: { light: 8, dark: 8 }, scopes: ["radius"] },
      ],
    );
    const { css, skipped, issues } = generateTailwindTheme(tokenSetOf(collection));
    expect(skipped).toEqual([]);
    expect(issues).toEqual([]);
    expect(css).toBe(
      [
        "@theme reference {",
        "  --color-brand-primary: var(--color-brand-primary);",
        "  --radius-lg: var(--radius-lg);",
        "  --spacing-md: var(--spacing-md);",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("uses scopes over names and emits a distinct key through @theme inline", () => {
    const { collection } = buildCollection(
      "Base",
      ["Mode 1"],
      [
        { name: "brand/accent", type: "color", values: { "Mode 1": "#f00" }, scopes: ["fill"] },
        { name: "gap/tight", type: "number", values: { "Mode 1": 4 }, scopes: ["gap"] },
        { name: "w/bold", type: "number", values: { "Mode 1": 700 }, scopes: ["font-weight"] },
        {
          name: "typeface/sans",
          type: "string",
          values: { "Mode 1": "Inter, sans-serif" },
          scopes: ["font-family"],
        },
      ],
    );
    const { css, skipped } = generateTailwindTheme(tokenSetOf(collection));
    expect(skipped).toEqual([]);
    expect(css.startsWith("@theme inline {")).toBe(true);
    expect(css).toContain("--color-brand-accent: var(--brand-accent);");
    expect(css).toContain("--spacing-gap-tight: var(--gap-tight);");
    expect(css).toContain("--font-typeface-sans: var(--typeface-sans);");
    expect(css).toContain("--font-weight-w-bold: var(--w-bold);");
  });

  it("converts a unitless length to px and keeps a unit-bearing one as is", () => {
    const { collection } = buildCollection(
      "Base",
      ["Mode 1"],
      [
        { name: "text/lg", type: "number", values: { "Mode 1": 20 } },
        { name: "pad/sm", type: "number", values: { "Mode 1": 4 }, scopes: ["spacing"] },
      ],
    );
    const { css, skipped } = generateTailwindTheme(tokenSetOf(collection));
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.reason).toBe("unitless_dimension");
    expect(css).toContain("--spacing-pad-sm: var(--pad-sm);");
  });

  it("emits breakpoints as literal lengths, following aliases, never var()", () => {
    const { collection, vars } = buildCollection(
      "Base",
      ["Mode 1"],
      [
        { name: "breakpoint/md", type: "number", values: { "Mode 1": 768 }, scopes: ["size"] },
        { name: "size/tablet", type: "number", values: { "Mode 1": 1024 } },
        { name: "breakpoint/lg", type: "number", values: { "Mode 1": 0 } },
      ],
    );
    const lg = collection.variables[vars["breakpoint/lg"]!]!;
    lg.values = { [collection.defaultModeId]: { alias: vars["breakpoint/md"]! } };
    const { css, skipped } = generateTailwindTheme(tokenSetOf(collection));
    expect(skipped.map((s) => s.reason)).toEqual(["no_namespace"]);
    expect(css).toBe(
      ["@theme {", "  --breakpoint-lg: 768px;", "  --breakpoint-md: 768px;", "}", ""].join("\n"),
    );
  });

  it("skips a breakpoint that does not resolve to a positive number", () => {
    const { collection } = buildCollection(
      "Base",
      ["Mode 1"],
      [{ name: "breakpoint/zero", type: "number", values: { "Mode 1": 0 } }],
    );
    const result = generateTailwindTheme(tokenSetOf(collection));
    expect(result.skipped.map((s) => s.reason)).toEqual(["unresolved_breakpoint"]);
    expect(result.css).toBe("");
  });

  it("does not map shadow strings and reports them", () => {
    const { collection } = buildCollection(
      "Base",
      ["Mode 1"],
      [{ name: "shadow/card", type: "string", values: { "Mode 1": "0 1px 2px #000" } }],
    );
    const result = generateTailwindTheme(tokenSetOf(collection));
    expect(result.css).toBe("");
    expect(result.skipped.map((s) => s.reason)).toEqual(["no_namespace"]);
  });

  it("skips and reports variables without a namespace, booleans and broken aliases", () => {
    const { collection, vars } = buildCollection(
      "Base",
      ["Mode 1"],
      [
        { name: "misc/thing", type: "number", values: { "Mode 1": 1 } },
        { name: "flag/beta", type: "boolean", values: { "Mode 1": true } },
        { name: "color/ok", type: "color", values: { "Mode 1": "#fff" } },
        { name: "color/dup", type: "color", values: { "Mode 1": "#000" }, cssName: "--custom" },
      ],
    );
    const { css, skipped } = generateTailwindTheme(tokenSetOf(collection));
    expect(skipped.map((s) => s.reason).sort()).toEqual(["no_namespace", "unsupported_type"]);
    expect(skipped.find((s) => s.reason === "no_namespace")?.variable).toBe(vars["misc/thing"]);
    expect(css).toContain("--color-ok: var(--color-ok);");
    expect(css).toContain("--color-dup: var(--custom);");
  });

  it("skips the later variable when two share a theme key", () => {
    const { collection } = buildCollection(
      "Base",
      ["Mode 1"],
      [
        { name: "color/a", type: "color", values: { "Mode 1": "#111" } },
        { name: "colors/a", type: "color", values: { "Mode 1": "#222" } },
      ],
    );
    const result = generateTailwindTheme(tokenSetOf(collection));
    expect(result.skipped.map((s) => s.reason)).toEqual(["duplicate_key"]);
  });

  it("returns an empty css for a set without mappable variables", () => {
    expect(
      generateTailwindTheme({ collections: {}, textStyles: {}, effectStyles: {}, gridStyles: {} }),
    ).toEqual({
      css: "",
      skipped: [],
      issues: [],
    });
  });
});
