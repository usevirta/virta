/**
 * Monaco and its workers. Only the code editor imports this module, and the code editor itself is
 * loaded lazily, so Monaco (several MB) is fetched the first time a code tab or drawer opens.
 */
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { buildCodeTheme, codeThemeName, readCodeTokens } from "./code-theme";

export { monaco };
export { MonacoBinding } from "y-monaco";

let configured = false;

/** Workers (bundled by Vite) and language services; runs once. */
export function setupMonaco(): typeof monaco {
  if (configured) return monaco;
  configured = true;
  globalThis.MonacoEnvironment = {
    getWorker: (_workerId, label) => {
      if (label === "css" || label === "scss" || label === "less") return new CssWorker();
      if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
      if (label === "typescript" || label === "javascript") return new TsWorker();
      return new EditorWorker();
    },
  };
  // Formatting is the explicit Prettier command (Format document), never a language service's.
  monaco.html.htmlDefaults.setModeConfiguration({
    ...monaco.html.htmlDefaults.modeConfiguration,
    documentFormattingEdits: false,
    documentRangeFormattingEdits: false,
  });
  monaco.css.cssDefaults.setModeConfiguration({
    ...monaco.css.cssDefaults.modeConfiguration,
    documentFormattingEdits: false,
    documentRangeFormattingEdits: false,
  });
  monaco.typescript.javascriptDefaults.setModeConfiguration({
    ...monaco.typescript.javascriptDefaults.modeConfiguration,
    documentRangeFormattingEdits: false,
    onTypeFormattingEdits: false,
  });
  return monaco;
}

/**
 * Generates the Monaco theme from the `--code-*` tokens in effect on `scope` and applies it. Monaco
 * themes are global: every editor follows the UI theme.
 */
export function applyCodeTheme(scope: Element, theme: "light" | "dark"): string {
  const name = codeThemeName(theme);
  monaco.editor.defineTheme(name, buildCodeTheme(readCodeTokens(scope), theme));
  monaco.editor.setTheme(name);
  return name;
}
