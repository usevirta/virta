import * as babel from "prettier/plugins/babel";
import * as estree from "prettier/plugins/estree";
import * as html from "prettier/plugins/html";
import * as postcss from "prettier/plugins/postcss";
import { format } from "prettier/standalone";
import type { CodeTab } from "./tabs";

export type FormatLanguage = CodeTab["language"];

const PARSERS: Record<FormatLanguage, string> = {
  html: "html",
  css: "css",
  javascript: "babel",
};

/**
 * Formats page source with Prettier (standalone, so it runs in the browser worker). Attributes,
 * `data-vid` included, are kept as written; only layout changes. Throws on a syntax error.
 */
export function formatWithPrettier(code: string, language: FormatLanguage): Promise<string> {
  return format(code, {
    parser: PARSERS[language],
    plugins: [html, postcss, babel, estree],
    printWidth: 100,
  });
}
