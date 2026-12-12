import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { AssetId, PageId, FontFace, newId, IconSet } from "@virta/schema";
import { isAllowedMime } from "@virta/schema/asset-mime";
import { assets, assetKind, type Db } from "@virta/schema/db";
import { ConflictError } from "@virta/schema/errors";
import { addPageAttachment, editFontFace, readFontFaces } from "@virta/schema/ops";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { agentApi, type AgentApi } from "../../lib/agent-api";
import { downloadAsset, MAX_UPLOAD_BYTES } from "../../lib/asset-download";
import { contentTarget, contentOwner } from "../content-target";
import { found, jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { checkSize, assertWrite, changeProject, invalid, writeHints } from "./common";
import { registerImports } from "./imports";
import { registerProjectLibrary } from "./project-library";
import { readyAsset } from "./ready-asset";
import type { AgentSession } from "../../session/agent-session";

const Ticket = z.discriminatedUnion("status", [
  z.object({ status: z.literal("exists"), uploadId: z.uuid() }),
  z.object({
    status: z.literal("upload"),
    uploadId: z.uuid(),
    upload: z.object({ url: z.url(), headers: z.record(z.string(), z.string()) }),
  }),
]);
const data = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("base64"),
    value: z
      .string()
      .min(4)
      .max(4 * Math.ceil(MAX_UPLOAD_BYTES / 3))
      .base64(),
  }),
  z.strictObject({ type: z.literal("url"), value: z.url().max(2048) }),
]);
export const IconSources = z
  .record(
    z.string().regex(/^[\p{L}\p{N}_.-]{1,120}$/u),
    z
      .string()
      .trim()
      .regex(/^(?:<\?xml[^>]*>\s*)?<svg(?:\s|\/?>)/i),
  )
  .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 32);

export function registerAssetTools(registry: ToolRegistry, deps: AgentApi & { db: Db }) {
  const { db } = deps;
  const { post, send } = agentApi(deps, "agent-uploads");
  registerProjectLibrary(registry, deps);
  registerImports(registry, db);
  async function upload(
    agent: AgentSession,
    signal: AbortSignal,
    kind: (typeof assetKind.enumValues)[number],
    mime: string,
    name: string,
    bytes: Buffer,
  ) {
    if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw invalid("Invalid asset size");
    const ticket = await post(
      agent,
      signal,
      "request",
      {
        ...(agent.libraryId ? { libraryId: agent.libraryId } : { projectId: agent.projectId }),
        kind,
        mime,
        name,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      Ticket,
    );
    if (ticket.status === "upload") {
      const put = await send(
        ticket.upload.url,
        {
          method: "PUT",
          redirect: "error",
          headers: ticket.upload.headers,
          body: new Uint8Array(bytes),
          signal,
        },
        "Asset storage PUT",
      );
      if (!put.ok) throw new ConflictError(`Asset storage PUT failed (HTTP ${String(put.status)})`);
    }
    return post(
      agent,
      signal,
      "confirm",
      { uploadId: ticket.uploadId },
      z.object({ id: AssetId, status: z.enum(["ready", "pending", "rejected"]) }),
    );
  }
  registry.register(
    defineTool({
      name: "font.set",
      title: "Set a font face",
      description:
        "Add or edit a ready font by asset ID. A null assetId removes a unique family, weight and style match.",
      draftTarget: true,
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({
        ...contentTarget,
        ...FontFace.omit({ order: true }).shape,
        assetId: AssetId.nullable(),
      }),
      handler: async ({ projectId, libraryId, assetId, ...face }, { session }) => {
        const agent = await session(contentOwner({ projectId, libraryId }));
        await assertWrite(db, agent);
        if (assetId) await readyAsset(db, agent, assetId, "font");
        return jsonResult(
          await changeProject(db, agent, (root) => {
            const fonts = found(root.library.record("fonts"), "Fonts");
            if (assetId) editFontFace(root, assetId, face.family, face, "agent");
            else {
              const matches = readFontFaces(root).filter(
                (current) =>
                  current.family === face.family &&
                  current.style === face.style &&
                  current.weight === face.weight,
              );
              if (matches.length > 1) throw invalid("Multiple font faces match");
              if (matches[0]) fonts.delete(matches[0].id, "agent");
            }
            return { faces: readFontFaces(root) };
          }),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "iconSet.import",
      title: "Import SVG icons",
      description:
        "Upload named SVG source strings and publish the icon set after worker sanitization.",
      draftTarget: true,
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({
        ...contentTarget,
        name: z.string().trim().min(1).max(128),
        svgs: IconSources,
      }),
      handler: async ({ projectId, libraryId, name, svgs }, { session, signal }) => {
        const agent = await session(contentOwner({ projectId, libraryId }));
        await assertWrite(db, agent);
        checkSize(svgs);
        const icons = new Map<string, AssetId>();
        for (const [key, svg] of Object.entries(svgs)) {
          const asset = await upload(
            agent,
            signal,
            "icon",
            "image/svg+xml",
            key + ".svg",
            Buffer.from(svg),
          );
          if (asset.status === "rejected") throw invalid("Rejected SVG");
          icons.set(key, asset.id);
        }
        const deadline = Date.now() + 30000;
        while (true) {
          const rows = await db
            .select({ status: assets.status })
            .from(assets)
            .where(
              and(
                libraryId ? eq(assets.libraryId, libraryId) : eq(assets.projectId, agent.projectId),
                eq(assets.workspaceId, agent.workspaceId),
                eq(assets.kind, "icon"),
                eq(assets.mime, "image/svg+xml"),
                inArray(assets.id, [...icons.values()]),
              ),
            );
          if (
            rows.length !== new Set(icons.values()).size ||
            rows.some((row) => row.status === "rejected")
          )
            throw invalid("Rejected SVG");
          if (rows.every((row) => row.status === "ready")) break;
          if (Date.now() >= deadline) throw new ConflictError("SVG sanitization still pending");
          await delay(300, undefined, { signal });
        }
        const iconSetId = newId<"IconSetId">();
        const set = IconSet.parse({ id: iconSetId, name, icons: Object.fromEntries(icons) });
        await changeProject(db, agent, (root) =>
          found(root.library.record("iconSets"), "Icon sets").set(iconSetId, set, "agent"),
        );
        return jsonResult({ iconSetId });
      },
    }),
  );
  registry.register(
    defineTool({
      name: "page.attach",
      title: "Attach an asset",
      description: "Attach a ready project asset to a page.",
      permission: "write",
      annotations: { ...writeHints(false), idempotentHint: true },
      input: z.strictObject({ projectId: ProjectIdInput, pageId: PageId, assetId: AssetId }),
      handler: async ({ projectId, pageId, assetId }, { session }) => {
        const agent = await session(projectId);
        const live = await assertWrite(db, agent);
        const [asset] = await db
          .select({ id: assets.id })
          .from(assets)
          .where(
            and(
              eq(assets.id, assetId),
              eq(assets.projectId, projectId),
              eq(assets.workspaceId, agent.workspaceId),
              eq(assets.status, "ready"),
            ),
          );
        found(asset, "Asset");
        return jsonResult(
          await changeProject(db, agent, (root) => {
            found(root.pages.at(pageId), "Page");
            addPageAttachment({ project: root, role: live.projectRole }, pageId, assetId);
            return { pageId, assetId };
          }),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "asset.upload",
      title: "Upload a project asset",
      description:
        "Upload base64 data or a public HTTPS resource through a signed upload ticket. Returns the asset URI and processing status.",
      permission: "write",
      annotations: { ...writeHints(false), openWorldHint: true },
      input: z.strictObject({
        projectId: ProjectIdInput,
        name: z.string().trim().min(1).max(255),
        kind: z.enum(assetKind.enumValues),
        mime: z.string().min(1).max(255),
        data,
      }),
      handler: async ({ projectId, name, kind, mime, data }, { session, signal }) => {
        const agent = await session(projectId);
        await assertWrite(db, agent);
        if (!isAllowedMime(kind, mime)) throw invalid("Media type not allowed for asset kind");
        const bytes =
          data.type === "base64"
            ? Buffer.from(data.value, "base64")
            : await downloadAsset(data.value, mime, signal);
        const asset = await upload(agent, signal, kind, mime, name, bytes);
        return jsonResult({ assetId: asset.id, uri: `asset://${asset.id}`, status: asset.status });
      },
    }),
  );
}
