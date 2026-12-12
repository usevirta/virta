import {
  assetRefKey,
  composeFrameDocument,
  type AssetReference,
  type FrameImport,
} from "@virta/render";
import {
  ConflictError,
  Page,
  ValidationError,
  type PageSource,
  type ProjectDocAccessor,
} from "@virta/schema";
import { COMPONENTS_PATH, relativeTo, TOKENS_PATH } from "./file-tree";
import type { ExportOptions } from "./options";

export function slugBase(name: string, fallback = "page"): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 100)
    .replace(/^-|-$/g, "");
  if (!slug) return fallback;
  return /^(con|prn|aux|nul|com\d|lpt\d)$/.test(slug) ? `${fallback}-${slug}` : slug;
}

/** Allocate once in id order so Yjs insertion order cannot change a manifest or flow link. */
export function exportPages(project: ProjectDocAccessor) {
  const used = new Set<string>();
  const next = new Map<string, number>();
  const pages = [];
  for (const id of project.pages.ids().sort()) {
    const page = Page.parse(project.pages.get(id));
    if (page.id !== id) throw new ConflictError("Mismatched page id in version");
    const folder = page.kind === "email" ? "emails" : "pages";
    const base = slugBase(page.name);
    let slug = base;
    let suffix = next.get(base) ?? 2;
    while (used.has(slug)) slug = `${base}-${suffix++}`;
    next.set(base, suffix);
    used.add(slug);
    pages.push({ page, slug, path: `${folder}/${slug}.html` });
  }
  return pages;
}

export interface PageResources {
  /** Paths relative to the tree root, in linked library order. */
  libraryStyles?: readonly string[];
  /** Return a URL relative to the exported HTML file or an absolute public URL.
   * Required for pinned imports and asset:// references. Unresolved assets fail the export. */
  resolveAsset?: (ref: AssetReference, from: string) => string | undefined;
}

export function composePage(
  page: Page,
  path: string,
  source: PageSource,
  options: ExportOptions,
  imports: FrameImport[],
  resources: PageResources,
): string {
  const name = options.datasets?.[page.id];
  if (name !== undefined && !Object.hasOwn(page.datasets, name)) {
    throw new ValidationError([
      {
        path: ["datasets", page.id],
        code: "unknown_dataset",
        message: "Dataset not found in version",
      },
    ]);
  }
  return composeFrameDocument({
    mode: "export",
    source,
    meta: page.meta,
    keepVids: options.keepVids,
    dataset: name === undefined ? null : page.datasets[name],
    resolveDataset: name !== undefined,
    stylesheets: [TOKENS_PATH, ...(resources.libraryStyles ?? [])].map((sheet) =>
      relativeTo(path, sheet),
    ),
    componentsUrl: relativeTo(path, COMPONENTS_PATH),
    imports,
    resolveAsset(ref) {
      const url = resources.resolveAsset?.(ref, path);
      if (!url) throw new ConflictError(`resolveAsset failed for asset://${assetRefKey(ref)}`);
      return url;
    },
  });
}
