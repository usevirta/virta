import { rewriteComponentAssets, rewriteCssAssets } from "./assets";
import { componentScriptElement } from "./components";
import { buildFrameCsp, normalizeImportOrigin, normalizeRenderOrigin } from "./csp";
import { escapeHtmlAttribute } from "./escape";
import { rewriteHtml } from "./html";
import { iconManifest } from "./icons";
import { grantedImportOrigins, importElements } from "./imports";
import {
  classicScriptElement,
  cspMetaElement,
  htmlElementAttributes,
  inlineModuleScript,
  librarySheetId,
  moduleScriptElement,
  pageMetaElements,
  RESET_CSS,
  SHEET_IDS,
  snapshotAttribute,
  styleElement,
} from "./parts";
import { renderTemplate, type TemplateData } from "./template";
import type { AssetResolver } from "./assets";
import type { FrameComponentDefinition } from "./components";
import type { FrameImport, ImportOriginRule } from "./imports";
import type { FrameSnapshot } from "./parts";
import type { Page, PageSource } from "@virta/schema";

/** A linked library or external import contributing CSS and/or ES module bundles. */
export interface FrameLibrary {
  /** Stable id (import or library id); names the hot-swappable sheet `library:<id>`. */
  id: string;
  css?: string;
  /** ES module bundles registering custom elements, loaded with `<script type="module">`. */
  moduleUrls?: readonly string[];
}

/** Compiled component definitions (07): shared CSS and the module registering the elements. */
export interface FrameComponents {
  css?: string;
  js?: string;
}

interface ComposeFrameCommon {
  source: PageSource;
  meta?: Page["meta"];
  /** `data-*` attributes for `<html>`: token modes and flags (08). */
  htmlAttributes?: Readonly<Record<string, string>>;
  iconRefs?: Readonly<Record<string, string>>;
  tokensCss?: string;
  libraries?: readonly FrameLibrary[];
  /**
   * External CSS and ESM imports (07 · External libraries), loaded after the libraries from the
   * URL `resolveAsset` gives their asset, with the integrity of their pinned SHA-256. The origins
   * they declare join the CSP in the editor only where `importAllowlist` grants them.
   */
  imports?: readonly FrameImport[];
  tailwindCss?: string;
  components?: FrameComponents;
  /**
   * Components available to the project (project library and linked library versions, 07); only
   * those the page uses, directly or through other components, are composed in, with the engine.
   */
  componentDefinitions?: readonly FrameComponentDefinition[];
  /** The `@virta/components` engine bundle (classic script); no components are composed without it. */
  componentEngine?: string;
  /** Called for every `asset://` reference in HTML attributes, CSS and meta tags (09). */
  resolveAsset?: AssetResolver;
  /**
   * Example values for the `{{key}}` placeholders of a template page (03 · Template pages): the
   * dataset the frame uses. The editor resolves placeholders whenever one is given.
   */
  dataset?: TemplateData | null;
}

export interface ComposeEditorFrameInput extends ComposeFrameCommon {
  mode: "editor";
  /** Allow nested frames in the page's meta policy when loaded through the frame shell. */
  allowFrames?: boolean;
  /** Origin serving assets and the runtime, e.g. `https://render.example.com`. */
  renderOrigin: string;
  /** Runtime bundle version: the 16 hex chars of `/runtime/<sha256-16>.js`. */
  runtimeVersion: string;
  /** Domains declared by the project imports; invalid entries are ignored. */
  importOrigins?: readonly string[];
  /**
   * The workspace's import origin allowlist (from the server, managed by its admins): an origin an
   * external import declares reaches the CSP only when listed here (`grantedImportOrigins`).
   */
  importAllowlist?: readonly ImportOriginRule[];
  /** The snapshot the runtime replays (`SNAPSHOT_ATTRIBUTE` on `<html>`); none for no replay. */
  snapshot?: FrameSnapshot;
  /**
   * The snapshot engine bundle (`/runtime/snapshot/<sha256-16>.js` and its `sha384-` integrity),
   * loaded only with a `snapshot`. Without it the runtime reports the snapshot as failed.
   */
  snapshotEngine?: SnapshotEngineBundle;
}

export interface SnapshotEngineBundle {
  version: string;
  integrity: string;
}

/** Export (13): no CSP, no runtime, by default no `data-vid` and no `data-virta-*` attributes. */
export interface ComposeExportFrameInput extends ComposeFrameCommon {
  mode: "export";
  keepVids?: boolean;
  /** Packaged sheets, in cascade order between reset and external imports. */
  stylesheets?: readonly string[];
  /** Standalone registration module, after imports and before page scripts. */
  componentsUrl?: string;
  /** "Resolve with dataset": placeholders stay intact in export unless this is set. */
  resolveDataset?: boolean;
}

export type ComposeFrameInput = ComposeEditorFrameInput | ComposeExportFrameInput;

const RUNTIME_VERSION = /^[0-9a-f]{16}$/;
/** A sha384 subresource integrity: 48 bytes in base64. */
const SHA384_INTEGRITY = /^sha384-[A-Za-z0-9+/]{64}$/;

export function runtimeUrl(renderOrigin: string, runtimeVersion: string): string {
  if (!RUNTIME_VERSION.test(runtimeVersion)) {
    throw new Error(`Invalid runtime version: ${runtimeVersion}`);
  }
  return `${normalizeRenderOrigin(renderOrigin)}/runtime/${runtimeVersion}.js`;
}

/** The `<script>` of the snapshot engine, checked against its integrity. */
function snapshotEngineScript(renderOrigin: string, engine: SnapshotEngineBundle): string {
  if (!RUNTIME_VERSION.test(engine.version)) {
    throw new Error(`Invalid snapshot engine version: ${engine.version}`);
  }
  if (!SHA384_INTEGRITY.test(engine.integrity)) {
    throw new Error(`Invalid snapshot engine integrity: ${engine.integrity}`);
  }
  return classicScriptElement(
    `${renderOrigin}/runtime/snapshot/${engine.version}.js`,
    engine.integrity,
  );
}

function isAllowedModuleUrl(url: string, origins: ReadonlySet<string>): boolean {
  try {
    return origins.has(new URL(url).origin);
  } catch {
    return false;
  }
}

/**
 * Composes the full HTML document of a frame, loaded as `srcdoc` or by the frame shell. Pure and
 * deterministic: the same input always yields the same string, in browsers and in Node.
 *
 * Order: doctype; `<html>` with mode attributes; `<head>` with charset, viewport, CSP, the
 * runtime from the render origin, title and meta tags, then the sheets reset, tokens, libraries,
 * external imports (links and module scripts, `imports.ts`),
 * Tailwind, component definitions (the engine and the components the page uses, see
 * `components.ts` for how they relate to datasets and snapshots), page `css` and `managedCss`;
 * `<body>` with the page `html` and the page `js` as a module.
 *
 * The runtime deliberately deviates from the task order (runtime last in `<body>`): it is a
 * classic, blocking script placed in `<head>`, before anything taken from the user. Two reasons:
 * - Malformed user HTML (an unclosed comment, `<plaintext>`, `<textarea>`, `<style>`, `<title>`,
 *   `<xmp>`, `<noscript>`, `<iframe>` or `<script>`) swallows everything after it, so a runtime
 *   after the page `html` might never be parsed.
 * - Inline classic scripts in the page `html` run as soon as they are parsed; the storage shim
 *   and error hooks must already be installed when they do.
 *
 * With a snapshot, the snapshot engine comes just before the runtime, also classic and blocking
 * (with its integrity: it runs in the frame like the runtime), so the runtime finds it at start
 * and installs the replay's determinism before any page script; frames without a snapshot do not
 * load it.
 *
 * The runtime therefore executes before `<body>` exists. Requirement for the runtime (M1-19,
 * M1-20): install the storage shims and error hooks synchronously at load, and defer any work
 * that needs the body or the page elements (measurement, rect maps, selection) until
 * `DOMContentLoaded`. The page and managed sheets are always present in the editor so the
 * runtime can swap them in even when empty.
 */
export function composeFrameDocument(input: ComposeFrameInput): string {
  const editor = input.mode === "editor";
  const { source, resolveAsset } = input;
  const sheetId = (id: string) => (editor ? id : null);
  const css = (text: string) => (resolveAsset ? rewriteCssAssets(text, resolveAsset) : text);

  let allowedModuleOrigins: ReadonlySet<string> | null = null;
  const head: string[] = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
  ];
  if (input.mode === "editor") {
    const renderOrigin = normalizeRenderOrigin(input.renderOrigin);
    const importOrigins = (input.importOrigins ?? [])
      .map(normalizeImportOrigin)
      .filter((origin): origin is string => origin !== null);
    const importGrants = grantedImportOrigins(input.imports ?? [], input.importAllowlist ?? []);
    allowedModuleOrigins = new Set([renderOrigin, ...importOrigins]);
    head.push(
      cspMetaElement(
        buildFrameCsp({
          renderOrigin,
          importOrigins,
          importGrants,
          allowFrames: input.allowFrames,
        }),
      ),
    );
    if (input.snapshot && input.snapshotEngine) {
      head.push(snapshotEngineScript(renderOrigin, input.snapshotEngine));
    }
    head.push(classicScriptElement(runtimeUrl(renderOrigin, input.runtimeVersion)));
  }
  head.push(...pageMetaElements(input.meta, resolveAsset));

  head.push(styleElement(RESET_CSS, sheetId(SHEET_IDS.reset)));
  if (input.mode === "export") {
    for (const href of input.stylesheets ?? []) {
      head.push(`<link rel="stylesheet" href="${escapeHtmlAttribute(href)}">`);
    }
  }
  if (input.tokensCss !== undefined) {
    head.push(styleElement(css(input.tokensCss), sheetId(SHEET_IDS.tokens)));
  }
  for (const library of input.libraries ?? []) {
    if (library.css !== undefined) {
      head.push(styleElement(css(library.css), sheetId(librarySheetId(library.id))));
    }
    for (const url of library.moduleUrls ?? []) {
      if (allowedModuleOrigins && !isAllowedModuleUrl(url, allowedModuleOrigins)) continue;
      head.push(moduleScriptElement(url));
    }
  }
  head.push(
    ...importElements(input.imports ?? [], {
      ...(resolveAsset ? { resolveAsset } : {}),
      allowedOrigins: allowedModuleOrigins,
    }),
  );
  if (input.tailwindCss !== undefined) {
    head.push(styleElement(css(input.tailwindCss), sheetId(SHEET_IDS.tailwind)));
  }
  if (input.mode === "export" && input.componentsUrl) {
    head.push(moduleScriptElement(input.componentsUrl));
  }
  if (input.components?.css !== undefined) {
    head.push(styleElement(css(input.components.css), sheetId(SHEET_IDS.components)));
  }
  if (input.components?.js) head.push(inlineModuleScript(input.components.js));
  if (input.componentEngine !== undefined && input.componentDefinitions) {
    const script = componentScriptElement({
      engine: input.componentEngine,
      definitions: resolveAsset
        ? input.componentDefinitions.map((definition) =>
            rewriteComponentAssets(definition, resolveAsset),
          )
        : input.componentDefinitions,
      pageTexts: [source.html, source.js],
    });
    if (script) head.push(script);
  }
  if (editor || source.css.trim()) {
    head.push(styleElement(css(source.css), sheetId(SHEET_IDS.page)));
  }
  if (editor || source.managedCss.trim()) {
    head.push(styleElement(css(source.managedCss), sheetId(SHEET_IDS.managed)));
  }

  const dataset = input.mode === "editor" || input.resolveDataset === true ? input.dataset : null;
  const page = dataset ? renderTemplate(source.html, dataset) : source.html;
  const html = rewriteHtml(page, {
    customElementAssets: input.mode === "export",
    stripVids: input.mode === "export" && !input.keepVids,
    resolveAsset,
  });
  const snapshot =
    input.mode === "editor" && input.snapshot ? snapshotAttribute(input.snapshot) : "";
  const icons =
    editor && input.iconRefs && resolveAsset ? iconManifest(input.iconRefs, resolveAsset) : {};
  const manifest = Object.keys(icons).length
    ? ` data-virta-icons="${escapeHtmlAttribute(JSON.stringify(icons))}"`
    : "";
  const pageScript = source.js.trim() ? inlineModuleScript(source.js) : "";

  // Line breaks only where the parser drops them or keeps them out of `<body>`: whitespace after
  // `</body>` or `</html>` would become a text node at the end of the body.
  return [
    "<!doctype html>",
    `<html${htmlElementAttributes(input.htmlAttributes)}${snapshot}${manifest}>`,
    "<head>",
    ...head,
    "</head>",
    `<body>${html}${pageScript}</body></html>`,
  ].join("\n");
}
