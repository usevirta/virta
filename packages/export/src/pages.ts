import {
  assetRefKey,
  composeFrameDocument,
  type AssetReference,
  type FrameImport,
} from "@virta/render";
import {
  createPagePathAllocator,
  ConflictError,
  Page,
  ValidationError,
  type PageSource,
  type ProjectDocAccessor,
} from "@virta/schema";
import { COMPONENTS_PATH, relativeTo, TOKENS_PATH } from "./file-tree";
import type { ExportOptions } from "./options";

export { slugBase } from "@virta/schema";
/** Allocate once in id order so Yjs insertion order cannot change a manifest or flow link. */
export function exportPages(project: ProjectDocAccessor) {
  const allocate = createPagePathAllocator();
  const pages = [];
  for (const id of project.pages.ids().sort()) {
    const page = Page.parse(project.pages.get(id));
    if (page.id !== id) throw new ConflictError("Mismatched page id in version");
    pages.push({ page, ...allocate(page) });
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
