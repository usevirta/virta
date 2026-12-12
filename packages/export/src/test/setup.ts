import { runExportWithAssets } from "../pipeline";
import { catalog, fixture } from "./fixture";
import type { TestProject } from "vitest/node";

export type ExportFiles = Record<string, string>;

declare module "vitest" {
  interface ProvidedContext {
    exportFiles: ExportFiles;
  }
}

export default async function setup(project: TestProject) {
  const { tree } = await runExportWithAssets(fixture(), catalog);
  project.provide(
    "exportFiles",
    Object.fromEntries(
      [...tree].map(([path, data]) => [
        path,
        typeof data === "string" ? data : new TextDecoder().decode(data),
      ]),
    ),
  );
}
