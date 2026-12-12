import { createHash } from "node:crypto";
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
import { FrameNode, Page, pageSourceToJSON, projectDoc } from "@virta/schema";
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
import {
  generateStylesCss,
  generateTokenCss,
  htmlAttributes,
  readTokenSet,
  mergeTokenSets,
  publishedTokenSet,
} from "@virta/tokens";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import { captureFrame, viewportDimension } from "../render/headless";
import { thumbnailAssets } from "../render/thumbnail-assets";
import { thumbnailComponents } from "../render/thumbnail-components";
import type { FrameThumbnailPayload } from "@virta/schema/queues";
import type { SigningKey } from "@virta/schema/signing";
import type { ObjectStorage } from "@virta/schema/storage";

const version = z.string().regex(/^[0-9a-f]{16}$/);
const manifestSchema = z.object({
  version,
});

async function readDoc(db: Db, id: string) {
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
  previous: { objectKey: string | null; renderError: string | null } | undefined,
  capture = captureFrame,
) {
  // Signed URLs expire. Hash stable asset identities and bytes instead.
  const hash = createHash("sha256")
    .update(JSON.stringify([input, viewport, assets.versions]))
    .digest("hex");
  const objectKey = prefix + "/" + hash + ".png";
  if (previous?.objectKey === objectKey && (await storage.head(objectKey)))
    return { objectKey, renderError: previous.renderError };
  const html = composeFrameDocument({
    ...input,
    resolveAsset: (ref) => assets.signed.get(assetRefKey(ref)),
  });
  const resources = new Set([
    runtimeUrl(input.renderOrigin, input.runtimeVersion),
    ...assets.signed.values(),
  ]);
  const result = await capture({ html, ...viewport, resources });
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
    .where(and(eq(docs.id, rootDocId), eq(docs.kind, "project")));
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
    const [sourceRow] = sourceDocId
      ? await db
          .select({ id: docs.id })
          .from(docs)
          .where(
            and(
              eq(docs.id, sourceDocId),
              eq(docs.parentDocId, rootDocId),
              eq(docs.ownerId, owner.projectId),
              eq(docs.kind, "page"),
            ),
          )
      : [];
    if (!parsed.success || !page?.success || !sourceRow) {
      await db.delete(frameThumbnails).where(slot);
      if (previous?.objectKey) await storage.delete(previous.objectKey);
      return;
    }
    await db
      .insert(frameThumbnails)
      .values({ rootDocId, frameId, sourceDocId: sourceRow.id })
      .onConflictDoUpdate({
        target: [frameThumbnails.rootDocId, frameThumbnails.frameId],
        set: { sourceDocId: sourceRow.id },
      });
    const sourceDoc = await readDoc(db, sourceRow.id);
    let source;
    try {
      source = pageSourceToJSON(sourceDoc);
    } finally {
      sourceDoc.destroy();
    }
    const { pageId, viewport, modes, dataset } = parsed.data;
    const response = await fetch(new URL("/runtime/manifest.json", origin), {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Runtime manifest unavailable");
    const manifest = manifestSchema.parse(await response.json());
    const linked = await libraries.linked(owner.projectId);
    const tokens = mergeTokenSets(
      readTokenSet(project).tokens,
      linked.map((library) => publishedTokenSet(library.tokens)),
    );
    const tokensCss = [generateTokenCss(tokens).css, generateStylesCss(tokens).css]
      .filter(Boolean)
      .join("\n");
    const components = await thumbnailComponents(
      db,
      rootDocId,
      project,
      [source.html, source.js],
      linked.flatMap((library) => library.components),
    );
    const imports = pinnedImports(project);
    const values = frameDataset(readPageDatasets(project, pageId), dataset)?.values;
    const html = values ? renderTemplate(source.html, values) : source.html;
    const tailwindCss = hasTailwindImport(project)
      ? (
          await compileFrameTailwind(
            readTailwindImportCss(project),
            [
              html,
              ...(components.componentDefinitions ?? []).map((component) => component.template),
            ],
            await readFile(new URL(import.meta.resolve("tailwindcss/index.css")), "utf8"),
          )
        ).css
      : undefined;
    const refs = collectAssetRefs({
      components: components.componentDefinitions,
      html,
      meta: page.data.meta,
      css: [source.css, source.managedCss, tokensCss, tailwindCss ?? ""],
    });
    refs.push(...imports.map((entry) => ({ kind: "id" as const, id: entry.assetId })));
    const assets = await thumbnailAssets(db, owner.projectId, owner.workspaceId, refs, origin, key);
    const result = await renderThumbnail(
      storage,
      `thumbs/${owner.workspaceId}/${owner.projectId}/${frameId}`,
      {
        ...components,
        mode: "editor",
        renderOrigin: origin,
        runtimeVersion: manifest.version,
        source,
        meta: page.data.meta,
        dataset: values,
        imports,
        tailwindCss,
        tokensCss,
        htmlAttributes: htmlAttributes(tokens, modes),
      },
      {
        width: viewportDimension(viewport.width),
        height: viewportDimension(viewport.height === "auto" ? parsed.data.h : viewport.height),
        autoHeight: viewport.height === "auto",
      },
      assets,
      previous,
    );
    await db.update(frameThumbnails).set(result).where(slot);
    if (previous?.objectKey && previous.objectKey !== result.objectKey)
      await storage.delete(previous.objectKey);
  } finally {
    root.destroy();
  }
}
