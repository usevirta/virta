import { parseManagedCss } from "@virta/render/managed-css";
import { can, type ProjectDocAccessor, type TokenSet } from "@virta/schema";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { ForbiddenError } from "@virta/schema/errors";
import {
  applyImportPlan,
  exportDtcg,
  generateTailwindTheme,
  importTailwindTheme,
  importDtcg,
  importFigmaVariables,
  MAX_IMPORT_CHARS,
  previewImport,
} from "@virta/tokens";
import { z } from "zod";
import { ProjectIdInput, jsonResult } from "../read/common";
import { projectTokens, tokenCss } from "../read/tokens";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, invalid, writeHints } from "./common";
import type { Db } from "@virta/schema/db";

function themeTokens(content: string) {
  let sheet;
  try {
    sheet = parseManagedCss(content);
  } catch {
    throw invalid("Invalid Tailwind CSS");
  }
  const values = new Map<string, string>();
  const declarations: { prop: string; value: string }[] = [];
  for (const block of sheet.nodes) {
    if (block.type === "rule" && block.selector === ":root") {
      for (const node of block.nodes) if (node.type === "decl") values.set(node.prop, node.value);
    } else if (block.type === "atrule" && block.name === "theme") {
      for (const node of block.nodes ?? []) if (node.type === "decl") declarations.push(node);
    }
  }
  return importTailwindTheme(declarations, values);
}

export function parseTokens(format: "tailwind" | "dtcg" | "figma", content: string) {
  return format === "tailwind"
    ? themeTokens(content)
    : format === "dtcg"
      ? importDtcg([{ name: "tokens.json", content }])
      : importFigmaVariables(content);
}

export function exportTokens(tokens: TokenSet, format: "dtcg" | "css" | "tailwind") {
  if (format === "dtcg") return JSON.stringify(exportDtcg(tokens).document);
  if (format === "css") return tokenCss(tokens);
  return tokenCss(tokens) + "\n" + generateTailwindTheme(tokens).css;
}

export function transfer(
  root: ProjectDocAccessor,
  incoming: ReturnType<typeof parseTokens>,
  mode: "merge" | "replace",
  dryRun = false,
) {
  const { plan, failure, canApply } = previewImport(
    projectTokens(root),
    incoming,
    mode === "merge" ? "skip" : "overwrite",
  );
  if (!plan) throw invalid(failure?.code ?? "No tokens to import");
  const applied = !dryRun && canApply;
  const result = jsonResult({
    plan: { entries: plan.entries, created: plan.created, issues: incoming.issues },
    applied,
  });
  if (applied) applyImportPlan(root, plan, "agent");
  return result;
}

export function registerTokenTransfer(registry: ToolRegistry, db: Db) {
  registry.register(
    defineTool({
      name: "tokens.import",
      title: "Import project tokens",
      description:
        "Import DTCG JSON, fetched Figma variables JSON or Tailwind @theme CSS. Merge skips conflicts. Replace overwrites matching variables. dryRun only previews.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({
        projectId: ProjectIdInput,
        format: z.enum(["dtcg", "figma", "tailwind"]),
        content: z.string().min(1).max(MAX_IMPORT_CHARS),
        mode: z.enum(["merge", "replace"]),
        dryRun: z.boolean().optional(),
      }),
      handler: async ({ projectId, format, content, mode, dryRun }, { session }) => {
        const agent = await session(projectId);
        await assertWrite(db, agent);
        const incoming = parseTokens(format, content);
        if (dryRun) return transfer(await agent.project(), incoming, mode, true);
        return changeProject(db, agent, (root) => transfer(root, incoming, mode));
      },
    }),
  );
  registry.register(
    defineTool({
      name: "tokens.export",
      title: "Export project tokens",
      description: "Serialize tokens as DTCG JSON, CSS or a Tailwind theme with its CSS variables.",
      permission: "export",
      annotations: { readOnlyHint: true },
      input: z.strictObject({
        projectId: ProjectIdInput,
        format: z.enum(["dtcg", "css", "tailwind"]),
      }),
      handler: async ({ projectId, format }, { session }) => {
        const agent = await session(projectId);
        const live = await findLiveAgentSession(db, agent.id);
        if (!live?.scopes.includes("export") || !can(live.projectRole, "export"))
          throw new ForbiddenError();
        return jsonResult({ text: exportTokens(projectTokens(await agent.project()), format) });
      },
    }),
  );
}
