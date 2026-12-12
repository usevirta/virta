import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { FileTree } from "../file-tree";
import type { exportPages } from "../pages";

const source = dirname(createRequire(import.meta.url).resolve("@virta/export"));

export function template(path: string) {
  return readFileSync(resolve(source, "../templates", path), "utf8");
}

/** All source folders move together so their relative imports remain valid. */
export function packageVite(entries: ReturnType<typeof exportPages>, tree: FileTree) {
  const output: FileTree = new Map();
  for (const [path, data] of tree) {
    const prefix = /^(pages|components|tokens|styles)\//.test(path) ? "src/" : "";
    output.set(prefix + path, data);
  }
  for (const entry of entries) {
    if (entry.page.kind !== "email") entry.path = "src/" + entry.path;
  }
  if (!entries.length)
    output.set(
      "index.html",
      '<!doctype html><html lang="en"><title>Pages</title><body>No pages</body></html>',
    );
  for (const name of ["package.json", "vite.config.js"]) output.set(name, template("vite/" + name));
  return output;
}
