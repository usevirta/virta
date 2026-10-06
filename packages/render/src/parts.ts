import { rewriteUrlValue } from "./assets";
import {
  escapeHtmlAttribute,
  escapeHtmlText,
  escapeScriptContent,
  escapeStyleContent,
} from "./escape";
import type { AssetResolver } from "./assets";
import type { Page } from "@virta/schema";

/**
 * Baseline reset shared by editor and export. Wrapped in `:where()` so it has zero specificity
 * and any page, token or library rule wins over it.
 */
export const RESET_CSS = [
  ":where(*, *::before, *::after) { box-sizing: border-box; }",
  ":where(html) { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }",
  ":where(body) { margin: 0; }",
].join("\n");

/**
 * Stable ids of the `<style data-virta-sheet>` elements, used by the runtime to replace a sheet
 * without reloading the frame. Library sheets use `library:<id>`.
 */
export const SHEET_IDS = {
  reset: "reset",
  tokens: "tokens",
  tailwind: "tailwind",
  components: "components",
  page: "page",
  managed: "managed",
} as const;

export function librarySheetId(libraryId: string): string {
  return `library:${libraryId}`;
}

/** Attribute naming the sheet for hot swapping. */
export const SHEET_ATTRIBUTE = "data-virta-sheet";

/**
 * `<style>` element for one sheet. `sheetId` is `null` in export output, which carries no
 * `data-virta-*` attributes.
 */
export function styleElement(css: string, sheetId: string | null): string {
  const attribute = sheetId === null ? "" : ` ${SHEET_ATTRIBUTE}="${escapeHtmlAttribute(sheetId)}"`;
  return `<style${attribute}>${escapeStyleContent(css)}</style>`;
}

/** Inline module script. */
export function inlineModuleScript(js: string): string {
  return `<script type="module">${escapeScriptContent(js)}</script>`;
}

export function moduleScriptElement(src: string): string {
  return `<script type="module" src="${escapeHtmlAttribute(src)}"></script>`;
}

export function classicScriptElement(src: string): string {
  return `<script src="${escapeHtmlAttribute(src)}"></script>`;
}

export function cspMetaElement(policy: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(policy)}">`;
}

/** `<title>` and `<meta name content>` elements from `Page.meta`, in their stored order. */
export function pageMetaElements(
  meta: Page["meta"] | undefined,
  resolveAsset?: AssetResolver,
): string[] {
  if (!meta) return [];
  const elements: string[] = [];
  if (meta.title) elements.push(`<title>${escapeHtmlText(meta.title)}</title>`);
  for (const tag of meta.tags) {
    const name = tag.name.trim();
    if (!name) continue;
    const content = resolveAsset ? rewriteUrlValue(tag.content, resolveAsset) : tag.content;
    elements.push(
      `<meta name="${escapeHtmlAttribute(name)}" content="${escapeHtmlAttribute(content)}">`,
    );
  }
  return elements;
}

/**
 * `data-*` attribute names allowed on `<html>` (token modes `data-mode-<collection>`, flags
 * `data-flag-<name>`, 08). The reserved `data-virta-` prefix is rejected.
 */
const HTML_ATTRIBUTE_NAME = /^data-(?!virta-)[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Serialized `<html>` attributes, sorted by name; invalid names are dropped. */
export function htmlElementAttributes(
  attributes: Readonly<Record<string, string>> | undefined,
): string {
  if (!attributes) return "";
  return Object.keys(attributes)
    .filter((name) => HTML_ATTRIBUTE_NAME.test(name))
    .sort()
    .map((name) => ` ${name}="${escapeHtmlAttribute(attributes[name]!)}"`)
    .join("");
}
