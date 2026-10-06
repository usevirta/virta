import { resolve } from "node:path";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";
import { checkParity, checkUnused, extractVars, run, type CatalogSet } from "./i18n-check";

const kinds = (issues: { kind: string }[]) => issues.map((issue) => issue.kind);

describe("checkParity", () => {
  const base: CatalogSet = {
    en: {
      common: {
        save: "Save",
        hello: "Hello {{name}}",
        n_one: "{{count}} a",
        n_other: "{{count}} b",
      },
    },
    it: {
      common: {
        save: "Salva",
        hello: "Ciao {{name}}",
        n_one: "{{count}} a",
        n_many: "{{count}} di a",
        n_other: "{{count}} b",
      },
    },
  };

  it("accepts matching catalogs with locale specific plural families", () => {
    expect(checkParity(base, "web")).toEqual([]);
  });

  it("fails on a key missing in it and in en", () => {
    const missingIt = structuredClone(base);
    delete missingIt["it"]?.["common"]?.["save"];
    const issues = checkParity(missingIt, "web");
    expect(kinds(issues)).toEqual(["missing-key"]);
    expect(issues[0]?.message).toContain('common:save is missing in "it"');

    const missingEn = structuredClone(base);
    delete missingEn["en"]?.["common"]?.["hello"];
    expect(checkParity(missingEn, "web")[0]?.message).toContain('missing in "en"');
  });

  it("fails on mismatched variables", () => {
    const set = structuredClone(base);
    (set["it"]?.["common"] as Record<string, string>)["hello"] = "Ciao {{nome}}";
    const issues = checkParity(set, "web");
    expect(kinds(issues)).toEqual(["vars-mismatch"]);
    expect(issues[0]?.message).toContain("{{name}}");
    expect(issues[0]?.message).toContain("{{nome}}");
  });

  it("requires the plural categories of each locale", () => {
    const set = structuredClone(base);
    delete set["it"]?.["common"]?.["n_many"];
    delete set["en"]?.["common"]?.["n_other"];
    expect(kinds(checkParity(set, "web")).sort()).toEqual(["plural-missing", "plural-missing"]);
  });

  it("rejects plural categories a locale does not use", () => {
    const set = structuredClone(base);
    (set["en"]?.["common"] as Record<string, string>)["n_many"] = "{{count}} c";
    expect(kinds(checkParity(set, "web"))).toEqual(["plural-extra"]);
  });

  it("reports a namespace missing in a locale", () => {
    const set: CatalogSet = {
      en: { common: { a: "A" }, extra: { b: "B" } },
      it: { common: { a: "A" } },
    };
    expect(kinds(checkParity(set, "web"))).toEqual(["missing-namespace"]);
  });
});

describe("extractVars", () => {
  it("reads the variable name before a format", () => {
    expect([...extractVars("{{date, datetime}} by {{ user }}")].sort()).toEqual(["date", "user"]);
  });
});

describe("checkUnused", () => {
  const catalogs = {
    common: {
      used: "U",
      other: { deep: "D" },
      items_one: "1",
      items_other: "n",
      dyn: { a: "A" },
      spare: "S",
    },
    errors: { locked: "L", extra: "E" },
  };
  const sources = [
    {
      path: "a.tsx",
      text: `const t = useT("common"); t("used"); t("common:other.deep"); t("items", { count }); t(\`dyn.\${x}\`);`,
    },
  ];

  it("flags unused keys and treats plural families and template prefixes as used", () => {
    const issues = checkUnused({
      catalogs,
      sources,
      errorCodes: ["locked"],
      extraErrorKeys: ["extra"],
    });
    expect(issues.map((i) => i.message)).toEqual(["common:spare is not used in source"]);
  });

  it("supports an allowlist and namespace options", () => {
    const issues = checkUnused({
      catalogs,
      sources: [{ path: "b.tsx", text: `const t = useT("errors"); t("used", { ns: "common" });` }],
      errorCodes: ["locked"],
      extraErrorKeys: ["extra"],
      allowUnused: ["common:other.*", "common:items", "common:dyn.*", "common:spare"],
    });
    expect(issues).toEqual([]);
  });

  it("counts panel title keys of definePanel as used in the common namespace", () => {
    const issues = checkUnused({
      catalogs: { common: { panels: { export: "Export" } } },
      sources: [{ path: "c.tsx", text: `definePanel({ id: "x", titleKey: "panels.export" });` }],
    });
    expect(issues).toEqual([]);
  });

  it("validates the errors namespace against the shared codes", () => {
    const issues = checkUnused({
      catalogs: { errors: { locked: "L", stray: "S" } },
      sources: [],
      errorCodes: ["locked", "forbidden"],
    });
    expect(kinds(issues)).toEqual(["missing-error-code", "unknown-error-code"]);
  });
});

describe("repository catalogs", () => {
  it("pass the check", () => {
    expect(run(resolve(import.meta.dirname, ".."))).toEqual([]);
  });
});

describe("no literal string in JSX", () => {
  async function lint(code: string) {
    const eslint = new ESLint({
      cwd: resolve(import.meta.dirname, ".."),
      overrideConfigFile: resolve(import.meta.dirname, "../eslint.config.js"),
      overrideConfig: [
        tseslint.configs.disableTypeChecked,
        { languageOptions: { parserOptions: { projectService: false } } },
      ],
    });
    const [result] = await eslint.lintText(code, { filePath: "apps/web/src/Fixture.tsx" });
    return (result?.messages ?? []).map((message) => message.ruleId);
  }

  it("fails on a literal in JSX text and attributes", async () => {
    expect(await lint("export const Fixture = () => <button>Save</button>;")).toContain(
      "i18next/no-literal-string",
    );
    expect(await lint('export const Fixture = () => <input placeholder="Name" />;')).toContain(
      "i18next/no-literal-string",
    );
  });

  it("allows translated text, className and data attributes", async () => {
    const code = `
      export const Fixture = ({ t }: { t: (key: string) => string }) => (
        <button className="primary" data-testid="save" type="button">{t("save")}</button>
      );`;
    expect(await lint(code)).not.toContain("i18next/no-literal-string");
  });
});
