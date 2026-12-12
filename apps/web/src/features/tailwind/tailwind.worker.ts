import { compile, __unstable__loadDesignSystem } from "tailwindcss";
import stylesheet from "tailwindcss/index.css?raw";
import plugin from "tailwindcss/plugin";
import { extractClasses } from "./classes";
import type { CompileRequest, CompileResult } from "./protocol";

let catalog: { config: string; utilities: string[] } | undefined;
self.onmessage = async ({ data }: MessageEvent<CompileRequest>) => {
  const warnings = new Set<string>();
  const result: CompileResult = { revision: data.revision, warnings: [] };
  const options: NonNullable<Parameters<typeof compile>[1]> = {
    loadModule(id, base, hint) {
      if (hint !== "plugin") throw new Error(id);
      warnings.add(id);
      return Promise.resolve({ path: id, base, module: plugin.withOptions(() => () => undefined) });
    },
    loadStylesheet(id, base) {
      if (id !== "tailwindcss") throw new Error(id);
      return Promise.resolve({ path: id, base, content: stylesheet });
    },
  };
  try {
    const css = /^\s*@import\s+["']tailwindcss["']\s*;/m.test(data.config)
      ? data.config
      : '@import "tailwindcss";\n' + data.config;
    const compiler = await compile(css, options);
    const compiled = compiler.build(extractClasses(data.sources));
    if (/@import\s/i.test(compiled)) throw new Error("@import");
    result.css = compiled;
    if (data.includeUtilities !== false && catalog?.config !== data.config) {
      const system = await __unstable__loadDesignSystem(css, options);
      catalog = {
        config: data.config,
        utilities: system
          .getClassList()
          .map(([name]) => name)
          .sort(),
      };
    }
    if (data.includeUtilities !== false && catalog) result.utilities = catalog.utilities;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  result.warnings = [...warnings];
  self.postMessage(result);
};
