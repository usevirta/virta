import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  assetRefKey,
  collectAssetRefs,
  composeFrameDocument,
  runtimeUrl,
  renderTemplate,
  type ComposeEditorFrameInput,
} from "@virta/render";
import { compileFrameTailwind } from "@virta/render/tailwind";
import { FrameNode, Page, Snapshot, pageSourceToJSON, projectDoc } from "@virta/schema";
import {
  applyStoredDoc,
  docs,
  frameThumbnails,
  loadDocState,
  projects,
  type Db,
} from "@virta/schema/db";
import { PublishedLibraries } from "@virta/schema/library-content";
import {
  frameDataset,
  readPageDatasets,
  pinnedImports,
  hasTailwindImport,
  readTailwindImportCss,
} from "@virta/schema/ops";
import { thumbnailCoolingDown, type FrameThumbnailPayload } from "@virta/schema/queues";
import {
  generateStylesCss,
  generateTokenCss,
  htmlAttributes,
  readTokenSet,
  mergeTokenSets,
  publishedTokenSet,
} from "@virta/tokens";
import { and, eq, isNull, sql } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import { captureFrame, viewportDimension } from "../render/headless";
import { thumbnailAssets } from "../render/thumbnail-assets";
import { thumbnailComponents } from "../render/thumbnail-components";
import type { ExportFrame } from "@virta/export";
import type { SigningKey } from "@virta/schema/signing";
import type { ObjectStorage } from "@virta/schema/storage";

const version = z.string().regex(/^[0-9a-f]{16}$/);
const manifestSchema = z.object({
  version,
  snapshotEngine: z
    .object({ version, integrity: z.string().regex(/^sha384-[A-Za-z0-9+/]{64}$/) })
    .optional(),
});

export async function readDoc(db: Db, id: string) {
  const stored = await loadDocState(db, id);
  if (!stored) throw new Error("Document unavailable");
  const document = new Y.Doc();
  applyStoredDoc(document, stored);
  return document;
}

export async function renderThumbnail(
  storage: Pick<ObjectStorage, "head" | "put">,
  prefix: string,
  input: ComposeEditorFrameInput,
  viewport: { width: number; height: number; autoHeight: boolean },
  assets: Awaited<ReturnType<typeof thumbnailAssets>>,
  previous:
    | {
        objectKey: string | null;
        renderError: string | null;
        failureCount?: number;
        failedAt?: Date | null;
      }
    | undefined,
  capture = captureFrame,
) {
  // Signed URLs expire. Hash stable asset identities and bytes instead.
  const hash = createHash("sha256")
    .update(JSON.stringify([input, viewport, assets.versions]))
    .digest("hex");
  const base = prefix + "/" + hash;
  const hit = previous?.objectKey?.startsWith(base + ".");
  const retry =
    previous?.renderError === "snapshot_timeout" &&
    !thumbnailCoolingDown({
      renderError: previous.renderError,
      failedAt: previous.failedAt ?? null,
      failureCount: previous.failureCount ?? 0,
    });
  if (hit && previous?.objectKey && !retry && (await storage.head(previous.objectKey)))
    return { objectKey: previous.objectKey, renderError: previous.renderError };
  // Each upload has a fresh key. A sweep can never race with reuse of an orphan.
  const objectKey = base + "." + randomUUID() + ".png";
  const result = await capture(captureInput(input, viewport, assets));
  await storage.put(objectKey, result.png, "image/png");
  return { objectKey, renderError: result.error };
}

export async function frameThumbnail(
  db: Db,
  storage: ObjectStorage,
  origin: string,
  key: SigningKey,
  { rootDocId, frameId }: FrameThumbnailPayload,
  libraries = new PublishedLibraries(db),
) {
  const [owner] = await db
    .select({ projectId: projects.id, workspaceId: projects.workspaceId })
    .from(docs)
    .innerJoin(projects, eq(projects.id, docs.ownerId))
    .where(and(eq(docs.id, rootDocId), eq(docs.kind, "project"), isNull(projects.archivedAt)));
  if (!owner) return;
  const root = await readDoc(db, rootDocId);
  try {
    const project = projectDoc(root);
    const frame = project.boards
      .ids()
      .map((id) => project.boards.at(id)?.record("nodes")?.get(frameId))
      .find((node) => node?.type === "frame");
    const slot = and(
      eq(frameThumbnails.rootDocId, rootDocId),
      eq(frameThumbnails.frameId, frameId),
    );
    const [previous] = await db.select().from(frameThumbnails).where(slot);
    const parsed = FrameNode.safeParse(frame);
    const page = parsed.success ? Page.safeParse(project.pages.get(parsed.data.pageId)) : null;
    const sourceDocId = page?.success ? page.data.sourceDocId : undefined;
    const sourceRow = await pageSourceRow(db, rootDocId, owner.projectId, sourceDocId);
    if (!parsed.success || !page?.success || !sourceRow) {
      await db.delete(frameThumbnails).where(slot);
      return;
    }
    await db
      .insert(frameThumbnails)
      .values({ rootDocId, frameId, sourceDocId: sourceRow.id })
      .onConflictDoUpdate({
        target: [frameThumbnails.rootDocId, frameThumbnails.frameId],
        set: { sourceDocId: sourceRow.id },
      });
    // A changed input hash can recover immediately from a timed-out replay.
    if (previous?.renderError !== "snapshot_timeout" && thumbnailCoolingDown(previous)) return;
    try {
      const { componentDocIds, input, viewport, assets } = await prepareFrame(
        db,
        origin,
        key,
        libraries,
        owner,
        rootDocId,
        project,
        page.data,
        parsed.data,
      );
      const result = await renderThumbnail(
        storage,
        `thumbs/${owner.workspaceId}/${owner.projectId}/${frameId}`,
        input,
        viewport,
        assets,
        previous,
      );
      const timeout = result.renderError === "snapshot_timeout";
      if (timeout && result.objectKey === previous?.objectKey) return;
      const same = previous?.objectKey?.split(".")[0] === result.objectKey.split(".")[0];
      await db
        .update(frameThumbnails)
        .set({
          ...result,
          componentDocIds,
          failedAt: timeout ? new Date() : null,
          failureCount: timeout ? (same ? (previous?.failureCount ?? 0) : 0) + 1 : 0,
        })
        .where(slot);
    } catch (error) {
      await db
        .update(frameThumbnails)
        .set({
          failedAt: new Date(),
          failureCount: sql`${frameThumbnails.failureCount} + 1`,
        })
        .where(slot);
      throw error;
    }
  } finally {
    root.destroy();
  }
}

export function captureInput(
  input: ComposeEditorFrameInput,
  viewport: { width: number; height: number; autoHeight: boolean },
  assets: Awaited<ReturnType<typeof thumbnailAssets>>,
) {
  const html = composeFrameDocument({
    ...input,
    resolveAsset: (ref) => assets.signed.get(assetRefKey(ref)),
  });
  const resources = new Set([
    runtimeUrl(input.renderOrigin, input.runtimeVersion),
    ...assets.signed.values(),
  ]);
  if (input.snapshotEngine)
    resources.add(
      new URL(`/runtime/snapshot/${input.snapshotEngine.version}.js`, input.renderOrigin).href,
    );
  return {
    html,
    ...viewport,
    snapshot: !!input.snapshot,
    resources,
    allowFrames: input.allowFrames === true,
  };
}

export async function pageSourceRow(
  db: Db,
  rootDocId: string,
  projectId: string,
  sourceDocId: string | undefined,
) {
  const [sourceRow] = sourceDocId
    ? await db
        .select({ id: docs.id })
        .from(docs)
        .where(
          and(
            eq(docs.id, sourceDocId),
            eq(docs.parentDocId, rootDocId),
            eq(docs.ownerId, projectId),
            eq(docs.kind, "page"),
          ),
        )
    : [];
  return sourceRow;
}

export async function prepareFrame(
  db: Db,
  origin: string,
  key: SigningKey,
  libraries: PublishedLibraries,
  owner: { projectId: string; workspaceId: string },
  rootDocId: string,
  project: ReturnType<typeof projectDoc>,
  page: Page,
  frame: Pick<FrameNode, "pageId" | "snapshotId" | "viewport" | "dataset" | "modes" | "h">,
  candidate?: Snapshot["actions"],
) {
  const sourceDoc = await readDoc(db, page.sourceDocId);
  let source;
  try {
    source = pageSourceToJSON(sourceDoc);
  } finally {
    sourceDoc.destroy();
  }
  const linked = await libraries.linked(owner.projectId);
  const tokens = mergeTokenSets(
    readTokenSet(project).tokens,
    linked.map((library) => publishedTokenSet(library.tokens)),
  );
  const components = await thumbnailComponents(
    db,
    rootDocId,
    project,
    [source.html, source.js],
    linked.flatMap((library) => library.components),
  );
  return prepareCapture(
    db,
    origin,
    key,
    owner,
    project,
    page,
    frame,
    source,
    tokens,
    components,
    candidate,
  );
}

export async function prepareCapture(
  db: Db,
  origin: string,
  key: SigningKey,
  owner: { projectId: string; workspaceId: string },
  project: ExportFrame["project"],
  page: Page,
  frame: Pick<FrameNode, "pageId" | "snapshotId" | "viewport" | "dataset" | "modes" | "h">,
  source: ExportFrame["source"],
  tokens: ReturnType<typeof mergeTokenSets>,
  { componentDocIds, ...components }: Awaited<ReturnType<typeof thumbnailComponents>>,
  candidate?: Snapshot["actions"],
) {
  const { snapshotId, pageId, viewport, modes, dataset } = frame;
  const replay = snapshotId && Snapshot.safeParse(project.snapshots.get(snapshotId));
  const deterministic = page.deterministic;
  const snapshot =
    candidate && snapshotId
      ? { seed: snapshotId, deterministic, actions: candidate, rejectSecretFields: true }
      : replay && replay.success && replay.data.pageId === pageId
        ? { seed: snapshotId, deterministic, actions: replay.data.actions }
        : deterministic
          ? { seed: pageId, deterministic, actions: [] }
          : undefined;
  const response = await fetch(new URL("/runtime/manifest.json", origin), {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Runtime manifest unavailable");
  const manifest = manifestSchema.parse(await response.json());
  const tokensCss = [generateTokenCss(tokens).css, generateStylesCss(tokens).css]
    .filter(Boolean)
    .join("\n");
  const imports = pinnedImports(project);
  const values = frameDataset(readPageDatasets(project, pageId), dataset)?.values;
  const html = values ? renderTemplate(source.html, values) : source.html;
  const tailwindCss = hasTailwindImport(project)
    ? (
        await compileFrameTailwind(
          readTailwindImportCss(project),
          [html, ...(components.componentDefinitions ?? []).map((component) => component.template)],
          await readFile(new URL(import.meta.resolve("tailwindcss/index.css")), "utf8"),
        )
      ).css
    : undefined;
  const refs = collectAssetRefs({
    components: components.componentDefinitions,
    html,
    meta: page.meta,
    css: [source.css, source.managedCss, tokensCss, tailwindCss ?? ""],
  });
  refs.push(...imports.map((entry) => ({ kind: "id" as const, id: entry.assetId })));
  const assets = await thumbnailAssets(db, owner.projectId, owner.workspaceId, refs, origin, key);
  return {
    componentDocIds,
    input: {
      ...components,
      mode: "editor",
      renderOrigin: origin,
      runtimeVersion: manifest.version,
      allowFrames: page.allowFrames === true,
      source,
      meta: page.meta,
      dataset: values,
      imports,
      tailwindCss,
      tokensCss,
      htmlAttributes: htmlAttributes(tokens, modes),
      snapshot,
      snapshotEngine: snapshot ? manifest.snapshotEngine : undefined,
    } satisfies ComposeEditorFrameInput,
    viewport: {
      width: viewportDimension(viewport.width),
      height: viewportDimension(viewport.height === "auto" ? frame.h : viewport.height),
      autoHeight: viewport.height === "auto",
    },
    assets,
  };
}
