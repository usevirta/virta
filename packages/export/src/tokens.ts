import { assetRefKey } from "@virta/render";
import { rewriteCssAssets } from "@virta/render/assets";
import { ConflictError, type ProjectDocAccessor, type TokenSet } from "@virta/schema";
import {
  exportDtcg,
  generateFontFaces,
  generateStylesCss,
  generateTailwindTheme,
  generateTokenCss,
  mergeTokenSets,
  readTokenSet,
} from "@virta/tokens";
import { TOKENS_PATH, type FileTree } from "./file-tree";
import { exportLibraryAssets } from "./library-assets";
import type { PageResources } from "./pages";

export const TAILWIND_PATH = "styles/tailwind.css";

export interface TokenResources {
  /** Published sets from the pinned libraries, in link order. */
  libraryTokens?: readonly TokenSet[];
}

export type TailwindCompiler = (config: string, classes: readonly string[]) => Promise<string>;

export function resolveStyleAssets(
  css: string,
  from: string,
  resolve: PageResources["resolveAsset"],
) {
  return rewriteCssAssets(css, (ref) => {
    const url = resolve?.(ref, from);
    if (!url) throw new ConflictError(`resolveAsset failed for asset://${assetRefKey(ref)}`);
    return url;
  });
}

export function exportTokens(
  project: ProjectDocAccessor,
  tree: FileTree,
  input: TokenResources & PageResources,
  markup: readonly string[],
  styles: readonly string[],
  tailwind: boolean,
) {
  const tokens = mergeTokenSets(readTokenSet(project).tokens, input.libraryTokens ?? []);
  const css = [generateTokenCss(tokens).css, generateStylesCss(tokens).css]
    .filter(Boolean)
    .join("\n");
  const used = exportLibraryAssets(project, tree, input, markup, [...styles, css]);
  const sheet = [generateFontFaces(used, (ref) => ref), css].filter(Boolean).join("\n");
  tree.set(TOKENS_PATH, resolveStyleAssets(sheet, TOKENS_PATH, input.resolveAsset));
  tree.set("tokens/tokens.json", JSON.stringify(exportDtcg(tokens).document, null, 2));
  if (!tailwind) return;
  tree.set(
    "tokens/tailwind.theme.css",
    resolveStyleAssets(
      generateTailwindTheme(tokens).css,
      "tokens/tailwind.theme.css",
      input.resolveAsset,
    ),
  );
}
