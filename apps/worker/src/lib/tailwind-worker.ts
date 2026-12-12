import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import { compile } from "tailwindcss";
import plugin from "tailwindcss/plugin";

/** Match the editor worker. Only the bundled stylesheet can load, never project modules. */
async function compileTailwind(config: string, classes: string[]) {
  const css = /^\s*@import\s+["']tailwindcss["']\s*;/m.test(config)
    ? config
    : '@import "tailwindcss";\n' + config;
  const compiler = await compile(css, {
    loadModule(id, base, hint) {
      if (hint !== "plugin") throw new Error(id);
      return Promise.resolve({ path: id, base, module: plugin.withOptions(() => () => undefined) });
    },
    async loadStylesheet(id, base) {
      if (id !== "tailwindcss") throw new Error(id);
      const content = await readFile(new URL(import.meta.resolve("tailwindcss/index.css")), "utf8");
      return { path: id, base, content };
    },
  });
  const compiled = compiler.build(classes);
  if (/@import\s/i.test(compiled)) throw new Error("@import");
  return compiled;
}

const { config, classes } = workerData as { config: string; classes: string[] };
const css = await compileTailwind(config, classes);
parentPort!.postMessage(Buffer.byteLength(css) > 2 * 1024 * 1024 ? null : css);
