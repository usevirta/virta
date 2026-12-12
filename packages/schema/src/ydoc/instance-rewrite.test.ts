import { expect, it } from "vitest";
import { rewriteInstanceTags } from "./instance-rewrite";

it("rewrites nested instances and template content, preserving vids, attributes, children and raw text", () => {
  const pages = [
    '<ACME-CARD data-vid="12345678" title="<acme-card>"><acme-card>X</acme-card></ACME-CARD >',
    '<template><acme-card>Two</acme-card></template><!--<acme-card>--><script>"<acme-card>"</script>',
  ];
  expect(
    pages.map((page) => rewriteInstanceTags(page, new Map([["acme-card", "acme-copy-card"]]))),
  ).toEqual([
    '<acme-copy-card data-vid="12345678" title="<acme-card>"><acme-copy-card>X</acme-copy-card></acme-copy-card >',
    '<template><acme-copy-card>Two</acme-copy-card></template><!--<acme-card>--><script>"<acme-card>"</script>',
  ]);
});
