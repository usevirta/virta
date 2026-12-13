import { expect, it, vi } from "vitest";
import { createPreviewCache } from "./preview-cache";

const input = {
  source: { html: "<app-tag></app-tag>", css: "", managedCss: "", js: "" },
  tokensCss: "--bg:red",
};
it("reuses equivalent revisions and invalidates on token, source, asset or runtime changes", () => {
  const cache = createPreviewCache();
  const compose = vi.fn(() => "document");
  cache(compose, input);
  cache(compose, structuredClone(input));
  expect(compose).toHaveBeenCalledTimes(1);
  cache(compose, { ...input, tokensCss: "--bg:blue" });
  cache(compose, { ...input, source: { ...input.source, html: "<app-tag small></app-tag>" } });
  cache(compose, { ...input, assets: "new" });
  expect(compose).toHaveBeenCalledTimes(4);
  expect(cache(() => "next", input)).toBe("next");
});

it("evicts old revisions within the document budget", () => {
  const cache = createPreviewCache(JSON.stringify(input).length + 10);
  const compose = vi.fn(() => "doc");
  cache(compose, input);
  cache(compose, { ...input, tokensCss: "--bg:tan" });
  cache(compose, input);
  expect(compose).toHaveBeenCalledTimes(3);
});
