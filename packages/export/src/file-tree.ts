import { posix } from "node:path";

/** Paths are relative to the export root, with forward slashes in every profile. */
export type FileTree = Map<string, string | Uint8Array>;

export const TOKENS_PATH = "tokens/tokens.css";
export const COMPONENTS_PATH = "components/index.js";

/** Both files are addressed from the export root. */
export function relativeTo(fromPath: string, toPath: string): string {
  return posix.relative(posix.dirname(fromPath), toPath);
}
