import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appCsp } from "@virta/render/csp";
import { frameShellUrl } from "@virta/render/frame-shell";
import react from "@vitejs/plugin-react";
import { build, defineConfig, type Plugin } from "vite";

/** The app document's policy for dev and preview. nginx and Caddy send the same headers. */
const renderOrigin = process.env.VITE_RENDER_ORIGIN_URL || "http://localhost:3105";
const headers = {
  "Content-Security-Policy": appCsp(frameShellUrl(renderOrigin)),
  "X-Frame-Options": "DENY",
};

const ENGINE_MODULE = "virtual:virta-component-engine";
const COMPONENTS_DIR = fileURLToPath(new URL("../../packages/components", import.meta.url));

/** Bundles the `@virta/components` engine entry into one minified classic script. */
async function buildComponentEngine(): Promise<string> {
  const output = await build({
    root: COMPONENTS_DIR,
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      target: "es2022",
      lib: {
        entry: `${COMPONENTS_DIR}/src/frame.ts`,
        formats: ["iife"],
        name: "VirtaComponentEngine",
        fileName: () => "engine.js",
      },
    },
  });
  for (const result of Array.isArray(output) ? output : [output]) {
    if (!("output" in result)) continue;
    const chunk = result.output.find((item) => item.type === "chunk");
    if (chunk) return chunk.code;
  }
  throw new Error("Component engine build produced no chunk");
}

/**
 * `virtual:virta-component-engine`: the engine source as a string, which frame documents inline
 * (frames have an opaque origin and a CSP that only admits the render origin and inline scripts).
 * Built once per server or build.
 */
function componentEngine(): Plugin {
  let code: Promise<string> | null = null;
  return {
    name: "virta-component-engine",
    resolveId: (id) => (id === ENGINE_MODULE ? `\0${ENGINE_MODULE}` : null),
    async load(id) {
      if (id !== `\0${ENGINE_MODULE}`) return null;
      code ??= buildComponentEngine();
      return `export default ${JSON.stringify(await code)};`;
    },
  };
}

function offlineShell(): Plugin {
  return {
    name: "virta-offline-shell",
    apply: "build",
    generateBundle(_, bundle) {
      const assets = [
        "/",
        "/favicon.svg",
        "/favicon-32.png",
        "/apple-touch-icon.png",
        "/icon-192.png",
        "/icon-512.png",
        ...Object.keys(bundle)
          .filter((file) => file.startsWith("assets/") && !file.endsWith(".map"))
          .map((file) => "/" + file),
      ];
      const version = createHash("sha256").update(assets.join("\n")).digest("hex");
      const worker = readFileSync(new URL("./offline-worker.js", import.meta.url), "utf8");
      this.emitFile({
        type: "asset",
        fileName: "offline.js",
        source: `self.virtaAssets=${JSON.stringify(assets)};self.virtaVersion="${version}";\n${worker}`,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), componentEngine(), offlineShell()],
  resolve: {
    alias: [
      // y-monaco imports `monaco-editor/esm/vs/...` by file path; the package's exports map
      // publishes the same files as `monaco-editor/...`.
      { find: /^monaco-editor\/esm\/vs\/(.*)$/, replacement: "monaco-editor/$1" },
    ],
  },
  // The code editor's dependencies load through a dynamic import; listing them lets the dev
  // server bundle them at startup instead of reloading the page when the editor first opens.
  optimizeDeps: {
    include: [
      "monaco-editor",
      "y-monaco",
      "y-protocols/awareness",
      "prettier/standalone",
      "prettier/plugins/babel",
      "prettier/plugins/estree",
      "prettier/plugins/html",
      "prettier/plugins/postcss",
      "fast-diff",
      "parse5",
      "tailwindcss",
      "tailwindcss/plugin",
    ],
  },
  worker: { format: "es" },
  server: { port: 5180, headers },
  preview: { headers },
});
