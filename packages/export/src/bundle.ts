import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const bundles = new Map<string, string>();
/** Bundle trusted package entry points only. Project scripts are never build inputs. */
export function browserBundle(entry: string): string {
  let code = bundles.get(entry);
  if (!code) {
    // Resolve from this package even when the caller bundles the pipeline into a worker.
    const fromExport = createRequire(createRequire(import.meta.url).resolve("@virta/export"));
    code = buildSync({
      entryPoints: [fromExport.resolve(entry)],
      bundle: true,
      write: false,
      platform: "browser",
      format: "esm",
      minify: true,
      legalComments: "none",
    }).outputFiles[0]!.text;
    bundles.set(entry, code);
  }
  return code;
}
