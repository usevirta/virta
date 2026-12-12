import {
  AssetId,
  allowedRule,
  ExternalImport,
  ExternalTag,
  ImportId,
  ImportOrigin,
  MAX_TAILWIND_SOURCE_BYTES,
  IMPORT_ORIGIN_ALLOWLIST_MAX,
  readImportAllowlist,
  type ImportOriginRule,
  type ProjectDocAccessor,
} from "@virta/schema";
import { workspaces, type Db } from "@virta/schema/db";
import {
  addImport,
  removeImport,
  setImportEnabled,
  readTailwindImportCss,
} from "@virta/schema/ops";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { ProjectIdInput, found, jsonResult } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, invalid, writeHints } from "./common";
import { readyAsset } from "./ready-asset";

export function checkOrigins(rules: readonly ImportOriginRule[], origins: readonly string[]) {
  if (origins.some((origin) => !allowedRule(rules, origin)))
    throw invalid("Origin not allowed by this workspace");
}

export function checkTailwindSize(project: ProjectDocAccessor, css: string) {
  const bytes = Buffer.byteLength(readTailwindImportCss(project, css));
  if (bytes > MAX_TAILWIND_SOURCE_BYTES) throw invalid("Tailwind source exceeds 64 KiB");
}
export const AddInput = z
  .strictObject({
    projectId: ProjectIdInput,
    kind: z.enum(["css", "esm", "tailwind"]),
    assetId: AssetId.optional(),
    css: z.string().max(MAX_TAILWIND_SOURCE_BYTES).optional(),
    version: z
      .string()
      .regex(/^4(?:\.\d+){0,2}$/)
      .optional(),
    registers: z.array(ExternalTag).max(500).optional(),
    origins: z.array(ImportOrigin).max(IMPORT_ORIGIN_ALLOWLIST_MAX).optional(),
  })
  .refine((v) =>
    v.kind === "tailwind"
      ? v.css !== undefined && !v.assetId && !v.registers && !v.origins
      : !!v.assetId && v.css === undefined && !v.version && (v.kind === "esm" || !v.registers),
  );

export function registerImports(registry: ToolRegistry, db: Db) {
  async function validate(workspaceId: string, origins: string[]) {
    const [workspace] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    checkOrigins(readImportAllowlist(found(workspace, "Workspace").settings), origins);
  }
  registry.register(
    defineTool({
      name: "import.add",
      title: "Add an external import",
      description:
        "Pin a ready CSS or ESM project asset with allowlisted origins, or configure Tailwind v4 CSS.",
      permission: "write",
      annotations: writeHints(false),
      input: AddInput,
      handler: async (
        { projectId, kind, assetId, css, version, registers, origins = [] },
        { session },
      ) => {
        const agent = await session(projectId);
        await assertWrite(db, agent);
        const pin = assetId
          ? await readyAsset(db, agent, assetId, kind === "css" ? "style" : "script")
          : null;
        await validate(agent.workspaceId, origins);
        return jsonResult(
          await changeProject(db, agent, (root) => {
            if (kind === "tailwind") {
              checkTailwindSize(root, css ?? "");
              return {
                importId: addImport(
                  root,
                  { kind, css: css ?? "", version: version ?? "4" },
                  "agent",
                ),
              };
            }
            const asset = found(pin, "Asset");
            return {
              importId: addImport(
                root,
                kind === "css"
                  ? { kind, ...asset, origins }
                  : { kind, ...asset, origins, registers: registers ?? [] },
                "agent",
              ),
            };
          }),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "import.update",
      title: "Change an external import",
      description:
        "Set enabled or pass remove=true to delete the import. Manage Git sources with import.git.",
      permission: "write",
      annotations: writeHints(true),
      input: z
        .strictObject({
          projectId: ProjectIdInput,
          importId: ImportId,
          enabled: z.boolean().optional(),
          remove: z.boolean().optional(),
        })
        .refine((v) => !!v.remove === (v.enabled === undefined)),
      handler: async ({ projectId, importId, enabled, remove }, { session }) => {
        const agent = await session(projectId);
        await assertWrite(db, agent);
        const entry = found(
          ExternalImport.safeParse((await agent.project()).imports.get(importId)).data,
          "Import",
        );
        if (entry.kind === "git") throw invalid("Use import.git");
        if (enabled && entry.kind !== "tailwind") {
          const asset = await readyAsset(
            db,
            agent,
            entry.assetId,
            entry.kind === "css" ? "style" : "script",
          );
          if (asset.sha256 !== entry.sha256) throw invalid("Import hash mismatch");
          await validate(agent.workspaceId, entry.origins ?? []);
        }
        await changeProject(db, agent, (root) => {
          if (
            JSON.stringify(ExternalImport.safeParse(root.imports.get(importId)).data) !==
            JSON.stringify(entry)
          )
            throw invalid("Import changed");
          if (remove) removeImport(root, importId, "agent");
          else {
            if (enabled && entry.kind === "tailwind" && entry.enabled === false)
              checkTailwindSize(root, entry.css);
            setImportEnabled(root, importId, !!enabled, "agent");
          }
        });
        return jsonResult({});
      },
    }),
  );
}
