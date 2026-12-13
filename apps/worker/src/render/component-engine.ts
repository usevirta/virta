import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

let engine: Promise<string> | undefined;

async function loadEngine() {
  try {
    return await fs.readFile(new URL(import.meta.resolve("#component-engine")), "utf8");
  } catch (error) {
    // Direct source launches can skip build:engine. Deployed workers require the shipped bundle.
    if (!import.meta.filename.endsWith(".ts") || (error as NodeJS.ErrnoException).code !== "ENOENT")
      throw error;
    const { build } = await import("esbuild");
    const entry = new URL("frame.ts", import.meta.resolve("@virta/components"));
    const result = await build({
      entryPoints: [fileURLToPath(entry)],
      bundle: true,
      platform: "browser",
      target: "es2022",
      minify: true,
      write: false,
    });
    return result.outputFiles[0]!.text;
  }
}

export function componentEngine() {
  return (engine ??= loadEngine().catch((error: unknown) => {
    engine = undefined;
    throw error;
  }));
}
