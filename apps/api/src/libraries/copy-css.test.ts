import { expect, it } from "vitest";
import { rewriteComponentCss } from "./copy-css";

it("rewrites nested component selectors and variable aliases without changing literal content", () => {
  expect(
    rewriteComponentCss(
      '@media screen { acme-card:not(acme-card[title="acme-card"]) { --tone: red; color: var(--tone); content: "--tone"; } }',
      new Map([["acme-card", "local-card"]]),
      new Map([["--tone", "--local-tone"]]),
    ),
  ).toBe(
    '@media screen { local-card:not(local-card[title="acme-card"]) { --local-tone: red; color: var(--local-tone); content: "--tone"; } }',
  );
});
