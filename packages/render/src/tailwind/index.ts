import { compile, __unstable__loadDesignSystem } from "tailwindcss";
import plugin from "tailwindcss/plugin";
import { extractClasses } from "./classes";
export { extractClasses } from "./classes";

/** Compile frame utilities without loading project-supplied modules or external stylesheets. */
export async function compileFrameTailwind(
  config: string,
  sources: Iterable<string>,
  stylesheet: string,
  warnings = new Set<string>(),
) {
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
  const css = /^\s*@import\s+["']tailwindcss["']\s*;/m.test(config)
    ? config
    : '@import "tailwindcss";\n' + config;
  const compiler = await compile(css, options);
  const compiled = compiler.build(extractClasses(sources));
  if (/@import\s/i.test(compiled)) throw new Error("@import");
  return { css: compiled, designSystem: () => __unstable__loadDesignSystem(css, options) };
}
