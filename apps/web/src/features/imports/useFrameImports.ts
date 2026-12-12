import { pinnedImports } from "@virta/schema/ops";
import { useMemo } from "react";
import { useYValue } from "../../collab/useYValue";
import { useImportAllowlist } from "./import-allowlist";
import type { AssetReference } from "@virta/render/assets";
import type { FrameImport, ImportOriginRule } from "@virta/render/imports";
import type { ProjectDocAccessor } from "@virta/schema";

const NONE: readonly FrameImport[] = [];
const NO_RULES: readonly ImportOriginRule[] = [];

export type FrameImports = {
  imports: readonly FrameImport[];
  /**
   * The rules of the workspace allowlist for the origins the imports declare: what the frame's CSP
   * may grant them (the composer intersects again). Empty unless the server lists them.
   */
  importAllowlist: readonly ImportOriginRule[];
};

const sameJson = <T>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The project's CSS and ESM imports every frame loads (07 · External libraries): enabled and
 * pinned to a SHA-256 only, by id, with the allowlist rules of the origins they declare. They
 * never run in the editor itself, only in the frames.
 */
export function useFrameImports(project: ProjectDocAccessor | null): FrameImports {
  const imports = usePinnedImports(project);
  const rules = useImportAllowlist()?.rules ?? NO_RULES;
  return useMemo(() => {
    const declared = new Set(imports.flatMap((entry) => entry.origins ?? []));
    const granted = rules.filter((rule) => declared.has(rule.origin));
    return { imports, importAllowlist: granted.length > 0 ? granted : NO_RULES };
  }, [imports, rules]);
}

function usePinnedImports(project: ProjectDocAccessor | null): readonly FrameImport[] {
  const imports = useYValue(
    project?.imports.y ?? null,
    () =>
      project
        ? pinnedImports(project).map(({ id, kind, assetId, sha256, origins }) => ({
            id,
            kind,
            assetId,
            sha256,
            ...(origins.length > 0 ? { origins } : {}),
          }))
        : [],
    sameJson,
  );
  return imports && imports.length > 0 ? imports : NONE;
}

/** The asset references of the imports: signed with the document's, a new answer reloads it. */
export function importReferences(imports: readonly FrameImport[]): AssetReference[] {
  return imports.map((entry) => ({ kind: "id", id: entry.assetId }));
}
