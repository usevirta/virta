import { extractClasses } from "@virta/render/tailwind-classes";
import {
  componentSourceDocId,
  componentSourceToJSON,
  ConflictError,
  migrateDoc,
  pageSourceToJSON,
  projectDoc,
} from "@virta/schema";
import {
  readPageDatasets,
  hasTailwindImport,
  pinnedImports,
  readTailwindImportCss,
} from "@virta/schema/ops";
import { parse, serialize } from "parse5";
import * as Y from "yjs";
import { createAssetExport, type AssetCatalog, type PublicDestination } from "./assets";
import { exportComponents, type ComponentResources } from "./components";
import { exportEmails } from "./email";
import { exportFlows, staticFlowLinks } from "./flows";
import { exportManifest, type ExportWarning } from "./manifest";
import { ExportOptions } from "./options";
import { composePage, exportPages } from "./pages";
import { packageAgent, type AgentResources } from "./profiles/agent";
import { packageStatic } from "./profiles/static";
import { packageVite } from "./profiles/vite";
import {
  exportTokens,
  resolveStyleAssets,
  TAILWIND_PATH,
  type TailwindCompiler,
  type TokenResources,
} from "./tokens";
import type { FileTree } from "./file-tree";

export interface ExportResources extends ComponentResources, TokenResources, AgentResources {
  catalog?: AssetCatalog;
  destination?: PublicDestination;
}

/** The exact cut returned by loadProjectVersion, including for a freshly captured version. */
export interface ExportInput extends ExportResources {
  versionId?: string;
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

function bodyMarkup(html: string) {
  const root = parse(html).childNodes.find((node) => "tagName" in node && node.tagName === "html");
  if (root && "tagName" in root) {
    for (const child of root.childNodes) {
      if ("tagName" in child && child.tagName === "body") return serialize(child);
    }
  }
  throw new ConflictError("Missing exported page body");
}

export async function runExport(
  input: ExportInput,
  options: ExportOptions = {},
  compile?: TailwindCompiler,
) {
  const parsed = ExportOptions.parse(options);
  const isStatic = (parsed.profile ?? "static") === "static";
  if (input.destination && !input.catalog)
    throw new ConflictError("Public export requires an asset catalog");
  const assets = input.catalog && createAssetExport(input.catalog, input.destination, !isStatic);
  const resources = { ...input, resolveAsset: assets?.resolveAsset ?? input.resolveAsset };
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, input.root.state);
    migrateDoc(doc);
    const project = projectDoc(doc);
    if (parsed.firstDatasets && !parsed.datasets) {
      parsed.datasets = Object.fromEntries(
        project.pages.ids().flatMap((id) => {
          const first = readPageDatasets(project, id)[0];
          return first ? [[id, first.name]] : [];
        }),
      );
    }
    let tree: FileTree = new Map();
    const entries = exportPages(project);
    const imports = pinnedImports(project);
    const emailImports = imports.filter((item) => item.kind === "css");
    const requiredImports = entries.some(({ page }) => page.kind !== "email")
      ? imports
      : emailImports;
    if (requiredImports.length && !resources.resolveAsset)
      throw new ConflictError("Pinned imports require resolveAsset");
    const tailwind = hasTailwindImport(project);
    if (tailwind) resources.libraryStyles = [...(input.libraryStyles ?? []), TAILWIND_PATH];
    const frameSources = new Map<string, ReturnType<typeof pageSourceToJSON>>();
    const documents: string[] = [];

    const links = exportFlows(project, entries, tree);
    for (const { page, path } of entries) {
      const state = input.sources.get(page.sourceDocId);
      if (!state) throw new ConflictError("Missing page source in version", { pageId: page.id });
      const source = readCheckpoint(state, pageSourceToJSON);
      if (parsed.profile === "agent") frameSources.set(page.id, { ...source });
      if (page.kind === "email") source.js = "";
      else if (isStatic && parsed.staticLinks)
        source.html = staticFlowLinks(source.html, links.get(page.id));
      const html = composePage(
        page,
        path,
        source,
        parsed,
        page.kind === "email" ? emailImports : imports,
        resources,
      );
      tree.set(path, html);
      documents.push(html);
    }
    const components = exportComponents(
      project,
      tree,
      resources,
      documents.map(bodyMarkup),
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
    const markup = [...documents, ...components.markup];
    if (tailwind) {
      if (!compile) throw new ConflictError("Tailwind import requires a compiler");
      const css = await compile(readTailwindImportCss(project), extractClasses(markup));
      const resolved = resolveStyleAssets(css, TAILWIND_PATH, resources.resolveAsset);
      tree.set(TAILWIND_PATH, resolved);
      components.styles.push(resolved);
    }
    exportTokens(project, tree, resources, markup, components.styles, tailwind);
    const warnings: ExportWarning[] = [];
    if (isStatic) packageStatic(project, entries, tree, parsed.mainFlow, warnings);
    await exportEmails(
      tree,
      entries.filter(({ page }) => page.kind === "email"),
      components.definitions,
      emailImports,
      warnings,
      input.catalog,
    );
    if (!isStatic) tree = packageVite(entries, tree);
    if (parsed.profile === "agent")
      await packageAgent(
        project,
        entries,
        tree,
        resources,
        frameSources,
        components.originals,
        parsed.includeComments ?? false,
        warnings,
      );
    tree.set(
      "virta.json",
      JSON.stringify(exportManifest(project, entries, warnings, input.versionId), null, 2),
    );
    await assets?.finish(tree);
    const pages = entries.map(({ page, slug, path }) => ({ id: page.id, slug, path }));
    return { tree, pages };
  } finally {
    doc.destroy();
  }
}
