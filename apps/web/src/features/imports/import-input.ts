import { normalizeImportOrigin } from "@virta/render/csp";
import { ExternalTag } from "@virta/schema";

const words = (value: string) => [...new Set(value.split(/[\s,]+/).filter((word) => word !== ""))];

/** The tags typed in "registered tags": comma or space separated, each once. */
export function parseTags(value: string): { tags: string[]; invalid: string[] } {
  const typed = words(value);
  const tags = typed.filter((word) => ExternalTag.safeParse(word).success);
  return { tags, invalid: typed.filter((word) => !tags.includes(word)) };
}

/** The domains typed for a bundle, as CSP origins; the ones that are not plain https origins apart. */
export function parseOrigins(value: string): { origins: string[]; invalid: string[] } {
  const origins: string[] = [];
  const invalid: string[] = [];
  for (const word of words(value)) {
    const origin = normalizeImportOrigin(/^[a-z]+:\/\//i.test(word) ? word : `https://${word}`);
    if (origin === null) invalid.push(word);
    else if (!origins.includes(origin)) origins.push(origin);
  }
  return { origins, invalid };
}
