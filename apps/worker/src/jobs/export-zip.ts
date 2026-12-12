import { ConflictError } from "@virta/schema/errors";
import { zip, type Zippable } from "fflate";
import type { FileTree } from "@virta/export";

export async function zipTree(tree: FileTree) {
  const files: Zippable = Object.create(null) as Zippable;
  let remaining = 256 * 1024 * 1024;
  if (tree.size > 65535) throw new ConflictError("Too many export files");
  for (const [path, value] of tree) {
    if (
      /[\\:\0]/.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === "..") ||
      Buffer.byteLength(path) > 65535
    )
      throw new ConflictError("Unsafe export path");
    const bytes = typeof value === "string" ? Buffer.from(value) : value;
    remaining -= bytes.length;
    if (remaining < 0) throw new ConflictError("Export too large");
    files[path] = [bytes, { level: typeof value === "string" ? 6 : 0 }];
  }
  return new Promise<Uint8Array>((resolve, reject) =>
    zip(files, (error, data) => (error ? reject(error) : resolve(data))),
  );
}
