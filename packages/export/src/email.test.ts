import { PageId } from "@virta/schema";
import { expect, it } from "vitest";
import { compileUtilities, emailFixture } from "./test/email-fixture";
import { ExportManifest, runExport } from "./index";

it.each(["static", "vite", "agent"] as const)(
  "inlines and expands the email for %s",
  async (profile) => {
    const { tree } = await runExport(emailFixture(), { profile, keepVids: true }, compileUtilities);
    const path = "emails/welcome.html";
    expect(
      ExportManifest.parse(JSON.parse(String(tree.get("virta.json")))).pageFiles[
        PageId.parse("000000000002")
      ],
    ).toBe(path);
    const html = String(tree.get(path));
    expect(html).not.toMatch(
      /var\(|<\/?[\w]+-|<script|<style|<link|<iframe|data-vid|data-virta|onclick|run\(\)|--ink/i,
    );
    for (const part of [
      "Shop",
      "Slot",
      "Pinned",
      "Text",
      profile === "static" ? "../assets/brand.svg" : "/assets/brand.svg",
      "display: grid",
      "font-size: 20px",
      "font-weight: 700",
      "font-weight: 600",
      "color: #123456",
      "padding: 12px",
    ])
      expect(html).toContain(part);
    expect(tree.get(profile === "static" ? "pages/home.html" : "src/pages/home.html")).toContain(
      "<shop-card",
    );
  },
);

it("resolves scoped variables, cyclic fallbacks and the important cascade", async () => {
  const { tree } = await runExport(emailFixture(), {}, () =>
    Promise.resolve(`
    :root { --loop: var(--loop) }
    shop-card { --size: 16px }
    shop-card b { font-size: var(--size); margin: var(--loop, var(--size)) }
    p { padding: 8px !important }
  `),
  );
  const html = tree.get("emails/welcome.html");
  expect(html).toContain("font-size: 16px");
  expect(html).toContain("margin: 16px");
  expect(html).toContain("padding: 8px");
  expect(html).not.toMatch(/var\(|padding: 12px/);
});

it("reports distinct unsupported CSS by slug while retaining supported selectors", async () => {
  const unsupported = [
    "a:hover",
    "x:focus",
    "p:not(.big)",
    "a + b",
    "a ~ b",
    "p::before",
    "[href^=foo]",
    ":is(x:hover)",
  ];
  const { tree } = await runExport(emailFixture(), {}, () =>
    Promise.resolve(`
    @media print { p { display:none } }
    @supports (display:grid) { p { display:grid } }
    @media print {}
    ${unsupported.join(", ")}, a:hover, p { border: 0 }
  `),
  );
  const { warnings } = ExportManifest.parse(JSON.parse(String(tree.get("virta.json"))));
  expect(tree.get("emails/welcome.html")).toContain("box-sizing: border-box;");
  expect(warnings).toEqual([
    { page: "welcome", kind: "unsupported-selector", detail: "*::before" },
    { page: "welcome", kind: "unsupported-selector", detail: "*::after" },
    { page: "welcome", kind: "unsupported-at-rule", detail: "@media print" },
    { page: "welcome", kind: "unsupported-at-rule", detail: "@supports (display:grid)" },
    ...unsupported.map((detail) => ({ page: "welcome", kind: "unsupported-selector", detail })),
  ]);
  expect(tree.get("emails/welcome.html")).toContain("border: 0;");
});

it("caps distinct CSS warnings at 50", async () => {
  const css = Array.from({ length: 60 }, (_, i) => `.item${i}:hover {}`).join("\n");
  const { tree } = await runExport(emailFixture(), {}, () => Promise.resolve(css));
  const { warnings } = ExportManifest.parse(JSON.parse(String(tree.get("virta.json"))));
  expect(warnings).toHaveLength(50);
  expect(warnings?.at(-1)).toMatchObject({ detail: ".item47:hover" });
});

it.each(["p {", "p: { color:red } p { border: 0 }"])("skips invalid CSS in %s", async (css) => {
  const { tree } = await runExport(emailFixture(), {}, () => Promise.resolve(css));
  const { warnings } = ExportManifest.parse(JSON.parse(String(tree.get("virta.json"))));
  const invalid = warnings?.find((warning) => warning.kind === "invalid-css");
  expect(invalid).toMatchObject({ page: "welcome" });
  expect(invalid).toHaveProperty("detail");
  expect(tree.get("emails/welcome.html")).toContain("color: #123456");
  if (css.includes("border")) expect(tree.get("emails/welcome.html")).toContain("border: 0;");
});
