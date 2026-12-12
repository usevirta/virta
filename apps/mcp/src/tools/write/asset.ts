import { createHash } from "node:crypto";
import { AssetId, PageId } from "@virta/schema";
import { isAllowedMime } from "@virta/schema/asset-mime";
import { assetAliases, assets, assetKind, type Db } from "@virta/schema/db";
import { ConflictError, DomainError, DOMAIN_ERROR_CODES } from "@virta/schema/errors";
import { addPageAttachment } from "@virta/schema/ops";
import { and, eq, gt, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { downloadAsset, MAX_UPLOAD_BYTES } from "../../lib/asset-download";
import {
  capped,
  CursorInput,
  encodeCursor,
  found,
  jsonResult,
  limitInput,
  paging,
  ProjectIdInput,
} from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, invalid, writeHints } from "./common";
import type { AgentSession } from "../../session/agent-session";

const MAX_ALIASES = 2000;
const fields = {
  id: assets.id,
  kind: assets.kind,
  name: assets.name,
  mime: assets.mime,
  size: assets.size,
  status: assets.status,
  width: assets.width,
  height: assets.height,
  sha256: assets.sha256,
};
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
export function registerAssetTools(
  registry: ToolRegistry,
  { db, apiUrl, request = fetch }: { db: Db; apiUrl: string; request?: typeof fetch },
) {
  async function send(url: string, init: RequestInit, operation: string) {
    try {
      return await request(url, init);
    } catch {
      init.signal?.throwIfAborted();
      throw new ConflictError(`${operation} failed to connect`);
    }
  }

  const post = async <T extends z.ZodType>(
    agent: AgentSession,
    signal: AbortSignal,
    path: string,
    body: Record<string, unknown>,
    schema: T,
  ) => {
    const operation = `Asset API ${path}`;
    const response = await send(
      `${apiUrl.replace(/\/+$/, "")}/agent-uploads/${agent.id}/${path}`,
      {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          authorization: `Bearer ${agent.sessionSecret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
      operation,
    );
    if (!response.ok) {
      const parsed = z
        .object({
          error: z.object({
            code: z.enum(DOMAIN_ERROR_CODES),
            message: z.string(),
            details: z.unknown().optional(),
          }),
        })
        .safeParse(await response.json().catch(() => null));
      if (parsed.success) {
        const { error } = parsed.data;
        throw new DomainError(error.code, error.message, error.details);
      }
      throw new ConflictError(`${operation} failed (HTTP ${String(response.status)})`);
    }
    const result = schema.safeParse(await response.json().catch(() => null));
    if (!result.success) throw new ConflictError(`${operation} returned an invalid response`);
    return result.data;
  };

  async function metadata<T extends { id: string }>(
    agent: AgentSession,
    signal: AbortSignal,
    items: T[],
  ) {
    if (!items.length) return { assets: [], truncated: false };
    const ids = items.map((row) => row.id);
    const signed = await post(
      agent,
      signal,
      "urls",
      { ids },
      z.object({
        ids: z.record(
          z.string(),
          z.object({ url: z.url().optional(), expiresAt: z.string().optional() }),
        ),
      }),
    );
    const { items: aliases, truncated } = capped(
      await db
        .select({ id: assetAliases.assetId, alias: assetAliases.alias })
        .from(assetAliases)
        .where(and(eq(assetAliases.projectId, agent.projectId), inArray(assetAliases.assetId, ids)))
        .orderBy(assetAliases.alias)
        .limit(MAX_ALIASES + 1),
      MAX_ALIASES,
    );
    return {
      truncated,
      assets: items.map((row) => ({
        ...row,
        aliases: aliases.filter((alias) => alias.id === row.id).map((alias) => alias.alias),
        ...signed.ids[row.id],
      })),
    };
  }
  registry.register(
    defineTool({
      name: "asset.list",
      title: "List assets",
      description:
        "List asset metadata in the session project, ordered by id. The truncated flag indicates more than 2000 aliases on this page.",
      permission: "read",
      annotations: { readOnlyHint: true },
      input: z.strictObject({
        projectId: ProjectIdInput,
        cursor: CursorInput.optional(),
        limit: limitInput(50, 200),
      }),
      handler: async ({ projectId, cursor, limit }, { session, signal }) => {
        const page = paging("assets", [projectId], { cursor, limit });
        const agent = await session(projectId);
        const rows = await db
          .select(fields)
          .from(assets)
          .where(
            and(
              eq(assets.projectId, projectId),
              eq(assets.workspaceId, agent.workspaceId),
              ne(assets.status, "rejected"),
              page.after ? gt(assets.id, page.after) : undefined,
            ),
          )
          .orderBy(assets.id)
          .limit(limit + 1);
        const items = rows.slice(0, limit);
        return jsonResult({
          ...(await metadata(agent, signal, items)),
          nextCursor:
            rows.length > limit ? encodeCursor("assets", [projectId], items[limit - 1]!.id) : null,
        });
      },
    }),
  );
  registry.register(
    defineTool({
      name: "asset.get",
      title: "Get asset metadata",
      description: "Get metadata for a project asset.",
      permission: "read",
      annotations: { readOnlyHint: true },
      input: z.strictObject({ projectId: ProjectIdInput, assetId: AssetId }),
      handler: async ({ projectId, assetId }, { session, signal }) => {
        const agent = await session(projectId);
        const [asset] = await db
          .select(fields)
          .from(assets)
          .where(
            and(
              eq(assets.id, assetId),
              eq(assets.projectId, projectId),
              eq(assets.workspaceId, agent.workspaceId),
              ne(assets.status, "rejected"),
            ),
          );
        const {
          assets: [result],
          truncated,
        } = await metadata(agent, signal, [found(asset, "Asset")]);
        return jsonResult({ ...found(result, "Asset"), truncated });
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
        if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw invalid("Invalid asset size");
        const ticket = await post(
          agent,
          signal,
          "request",
          {
            projectId,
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
          if (!put.ok)
            throw new ConflictError(`Asset storage PUT failed (HTTP ${String(put.status)})`);
        }
        const asset = await post(
          agent,
          signal,
          "confirm",
          { uploadId: ticket.uploadId },
          z.object({ id: AssetId, status: z.enum(["ready", "pending", "rejected"]) }),
        );
        return jsonResult({ assetId: asset.id, uri: `asset://${asset.id}`, status: asset.status });
      },
    }),
  );
}
