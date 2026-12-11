import { fileURLToPath } from "node:url";
import { build } from "vite";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** The minified runtime bundle, built in memory from vite.config.ts. */
    runtimeBundle: string;
    /** The minified snapshot engine bundle, built in memory from vite.engine.config.ts. */
    snapshotEngineBundle: string;
  }
}

/** Builds one bundle of the runtime package in memory and returns its code. */
async function bundle(packageDir: string, configFile: string): Promise<string> {
  const output = await build({
    root: packageDir,
    configFile: `${packageDir}/${configFile}`,
    logLevel: "silent",
    build: { write: false },
  });
  const results = Array.isArray(output) ? output : [output];
  for (const result of results) {
    if ("output" in result) {
      const chunk = result.output.find((item) => item.type === "chunk");
      if (chunk) return chunk.code;
    }
  }
  throw new Error(`${configFile} produced no chunk`);
}

export default async function setup(project: TestProject): Promise<void> {
  const packageDir = fileURLToPath(new URL("../..", import.meta.url));
  const [runtime, engine] = await Promise.all([
    bundle(packageDir, "vite.config.ts"),
    bundle(packageDir, "vite.engine.config.ts"),
  ]);
  project.provide("runtimeBundle", runtime);
  project.provide("snapshotEngineBundle", engine);
}
