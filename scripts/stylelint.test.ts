import { resolve } from "node:path";
import stylelint from "stylelint";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

async function lint(file: string) {
  const result = await stylelint.lint({
    files: resolve(root, "scripts/fixtures/stylelint", file),
    configFile: resolve(root, "stylelint.config.js"),
  });
  return result.results.flatMap((entry) => entry.warnings.map((warning) => warning.rule));
}

describe("stylelint rules for the UI", () => {
  it("accepts token-only stylesheets", async () => {
    expect(await lint("clean.css")).toEqual([]);
  });

  it("rejects a hex color in a component stylesheet", async () => {
    expect(await lint("hex.css")).toContain("color-no-hex");
  });

  it("rejects color functions with literal channels", async () => {
    expect(await lint("rgba.css")).toContain("function-disallowed-list");
  });

  it("rejects a --color- custom property", async () => {
    expect(await lint("reserved-property.css")).toContain("custom-property-pattern");
  });

  it("rejects reading a reserved project token", async () => {
    expect(await lint("reserved-use.css")).toContain("declaration-property-value-disallowed-list");
  });

  it("allows color literals in tokens.css only", async () => {
    const tokens = await stylelint.lint({
      files: resolve(root, "apps/web/src/ui/tokens.css"),
      configFile: resolve(root, "stylelint.config.js"),
    });
    expect(tokens.errored).toBe(false);
  });
});
