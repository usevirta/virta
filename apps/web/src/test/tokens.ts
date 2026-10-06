/// <reference types="node" />
import { readFileSync } from "node:fs";

const tokensCss = readFileSync(new URL("../ui/tokens.css", import.meta.url), "utf8");

export type TokenMap = Map<string, string>;

function declarations(block: string): TokenMap {
  const map: TokenMap = new Map();
  for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    map.set(match[1] ?? "", (match[2] ?? "").replace(/\s+/g, " ").trim());
  }
  return map;
}

/** Splits tokens.css into rule blocks keyed by selector (media queries are flattened). */
function blocks(css: string): Map<string, string> {
  const result = new Map<string, string>();
  const stripped = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@media[^{]+\{[\s\S]*?\}\s*\}/g, "");
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (match[1] ?? "").replace(/\s+/g, " ").trim();
    result.set(selector, `${result.get(selector) ?? ""}${match[2] ?? ""}`);
  }
  return result;
}

export type ParsedTokens = {
  shared: TokenMap;
  light: TokenMap;
  dark: TokenMap;
  /** Overrides under the (width < 1360px) media query. */
  narrow: TokenMap;
};

export function parseTokens(): ParsedTokens {
  const all = blocks(tokensCss);
  const find = (selector: string) => {
    const body = all.get(selector);
    if (body === undefined) throw new Error(`tokens.css has no rule for ${selector}`);
    return declarations(body);
  };
  const media = /@media \(width < 1360px\)\s*\{([\s\S]*?\})\s*\}/.exec(tokensCss);
  return {
    narrow: declarations(media?.[1] ?? ""),
    shared: find(":root"),
    light: find(':root, html[data-theme="light"], [data-theme-scope="light"]'),
    dark: find('html[data-theme="dark"], [data-theme-scope="dark"]'),
  };
}

export function resolveToken(map: TokenMap, name: string): string {
  const value = map.get(name);
  if (value === undefined) throw new Error(`Token ${name} is not defined`);
  return value;
}
