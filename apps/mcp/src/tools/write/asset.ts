import { createHash } from "node:crypto";
import { AssetId, PageId } from "@virta/schema";
import { isAllowedMime } from "@virta/schema/asset-mime";
import { assets, assetKind, type Db } from "@virta/schema/db";
import { ConflictError } from "@virta/schema/errors";
import { addPageAttachment } from "@virta/schema/ops";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { agentApi, type AgentApi } from "../../lib/agent-api";
import { downloadAsset, MAX_UPLOAD_BYTES } from "../../lib/asset-download";
import { found, jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, invalid, writeHints } from "./common";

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
export function registerAssetTools(registry: ToolRegistry, deps: AgentApi & { db: Db }) {
  const { db } = deps;
  const { post, send } = agentApi(deps, "agent-uploads");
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
