import {
  componentSourceDocId,
  componentSourceToJSON,
  ConflictError,
  migrateDoc,
  pageSourceToJSON,
  projectDoc,
} from "@virta/schema";
import { pinnedImports } from "@virta/schema/ops";
import * as Y from "yjs";
import { createAssetExport, type AssetCatalog, type PublicDestination } from "./assets";
import { exportComponents, type ComponentResources } from "./components";
import { exportLibraryAssets } from "./library-assets";
import { ExportOptions } from "./options";
import { composePage, exportPages } from "./pages";
import type { FileTree } from "./file-tree";

/** The exact cut returned by loadProjectVersion, including for a freshly captured version. */
export interface ExportInput extends ComponentResources {
  root: { docId: string; state: Uint8Array };
  sources: ReadonlyMap<string, Uint8Array>;
}

function readCheckpoint<T>(state: Uint8Array, read: (doc: Y.Doc) => T): T {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return read(doc);
  } finally {
    doc.destroy();
  }
}

export function runExport(input: ExportInput, options: ExportOptions = {}) {
  const parsed = ExportOptions.parse(options);
  return readCheckpoint(input.root.state, (doc) => {
    migrateDoc(doc);
    const project = projectDoc(doc);
    const tree: FileTree = new Map();
    const imports = pinnedImports(project);
    if (imports.length && !input.resolveAsset) {
      throw new ConflictError("Pinned imports require resolveAsset");
    }
    const pages = [];
    for (const { page, slug, path } of exportPages(project)) {
      const state = input.sources.get(page.sourceDocId);
      if (!state) throw new ConflictError("Missing page source in version", { pageId: page.id });
      const source = readCheckpoint(state, pageSourceToJSON);
      tree.set(path, composePage(page, path, source, parsed, imports, input));
      pages.push({ id: page.id, slug, path });
    }
    const markup = pages.map(({ path }) => tree.get(path) as string);
    const components = exportComponents(
      project,
      tree,
      input,
      markup.map((html) => html.slice(html.indexOf("<body>") + 6)),
      (component) => {
        const state = input.sources.get(componentSourceDocId(input.root.docId, component.id));
        if (!state)
          throw new ConflictError("Missing component source in version", {
            componentId: component.id,
          });
        return readCheckpoint(state, componentSourceToJSON);
      },
      parsed.keepVids ?? false,
    );
    exportLibraryAssets(project, tree, input, [...markup, ...components.markup], components.styles);
    return { tree, pages };
  });
}

/** Only return public links after every referenced file has been published. */
export async function runExportWithAssets(
  input: Omit<ExportInput, "resolveAsset">,
  catalog: AssetCatalog,
  options: ExportOptions = {},
  destination?: PublicDestination,
) {
  const assets = createAssetExport(catalog, destination);
  const output = runExport({ ...input, resolveAsset: assets.resolveAsset }, options);
  await assets.finish(output.tree);
  return output;
}
