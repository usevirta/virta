import { Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { collectAssetRefs, type AssetReference } from "@virta/render/assets";
import {
  can,
  componentSourceDoc,
  componentSourceDocId,
  Page,
  pageSourceDoc,
  projectDoc,
  readComponents,
  type ProjectDocAccessor,
} from "@virta/schema";
import { applyStoredDoc, assetAliases, docs, loadDocState, type Db } from "@virta/schema/db";
import { ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { readFontFaces, readImports } from "@virta/schema/ops";
import { eq, or, sql } from "drizzle-orm";
import * as Y from "yjs";
import { RateLimiter } from "../auth/rate-limiter";
import { DocFlushService } from "../collab/doc-flush.service";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";

/** What references an asset, with what the panel needs to show it and navigate to it. */
export type AssetUsageTarget =
  | {
      kind: "page";
      pageId: string;
      name: string;
      /** A frame showing the page, to navigate to; null when no board shows it. */
      frame: { boardId: string; nodeId: string } | null;
    }
  | { kind: "component"; componentId: string; name: string }
  | { kind: "image"; boardId: string; boardName: string; nodeId: string }
  | { kind: "font"; name: string }
  | { kind: "import"; importId: string; name: string }
  | { kind: "iconSet"; iconSetId: string; name: string };

/**
 * How the target references the asset: `id` (`asset://<id>` or an id field), `@<alias>` (through
 * a project alias) or `attachment` (a page attachment).
 */
export type AssetUsageVia = "id" | "attachment" | `@${string}`;

export type AssetUsageDto = AssetUsageTarget & { via: AssetUsageVia[] };

export type AssetUsagesDto = {
  /** Usages per asset id; assets nothing references are absent. */
  usages: Record<string, AssetUsageDto[]>;
};

/** A reference as scanned, before aliases are resolved (they change without a doc update). */
type RawRef =
  | { via: "id"; assetId: string }
  | { via: "alias"; alias: string }
  | { via: "attachment"; assetId: string };
type RawUsage = { target: AssetUsageTarget; refs: RawRef[] };

const CACHE_SIZE = 50;
const READ_CONCURRENCY = 8;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringOf = (value: unknown): string | null => (typeof value === "string" ? value : null);

function refOf(reference: AssetReference): RawRef {
  return reference.kind === "alias"
    ? { via: "alias", alias: reference.alias }
    : { via: "id", assetId: reference.id.toLowerCase() };
}

/** Maps `items` through `fn`, at most `limit` at once, keeping their order. */
async function mapLimited<I, O>(
  items: readonly I[],
  limit: number,
  fn: (item: I) => Promise<O>,
): Promise<O[]> {
  const out: O[] = new Array<O>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index] as I);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Where the assets of a project are used (09 · References): pages (markup, CSS, meta tags and
 * attachments), components of the project library (template, slot defaults, CSS), image nodes on
 * the boards and icon sets. Page sources are subdocuments the editor loads on demand, so the
 * scan runs here: the project document and its page and component sources are read as persisted
 * once the collab servers flushed them, and `collectAssetRefs` finds the references.
 *
 * The scan is cached per project and keyed by the newest stored update of each of its documents,
 * so any document update invalidates it; aliases are resolved on every request, from the table
 * they live in. Only a caller who can view the project gets its usages.
 */
/** Requests per user and minute: the panel reads usages once per opening. */
const RATE_LIMIT = { limit: 30, windowSeconds: 60 };

type CachedScan = { version: string; checkedAt: number; usages: RawUsage[] };

@Injectable()
export class UsagesService {
  private readonly logger = new Logger(UsagesService.name);
  /** Scans per project, least recently used first. */
  private readonly cache = new Map<string, CachedScan>();
  /** The scan running for a project: concurrent requests share it. */
  private readonly inflight = new Map<string, Promise<RawUsage[]>>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(DocFlushService) private readonly docFlush: DocFlushService,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  async usages(projectId: string, userId: string, fresh = false): Promise<AssetUsagesDto> {
    await this.rateLimiter.hit({ key: `asset-usages:${userId}`, ...RATE_LIMIT });
    const { project, role, rootDocId } = await this.projects.resolve(this.db, projectId, userId);
    if (!can(role, "view")) throw new ForbiddenError("No access to this project");
    const scanned = fresh
      ? await this.rescan(project.id, rootDocId, true)
      : await this.scan(project.id, rootDocId);
    const aliases = new Map(
      (
        await this.db
          .select({ alias: assetAliases.alias, assetId: assetAliases.assetId })
          .from(assetAliases)
          .where(eq(assetAliases.projectId, project.id))
      ).map((row) => [row.alias, row.assetId]),
    );
    return { usages: resolveUsages(scanned, aliases) };
  }

  /**
   * The project's references, as cheap as they can be: a scan younger than the freshness window
   * is served as is; otherwise one query reads the version of the project's documents, and only
   * a changed version (or no scan yet) pays the flush of the live documents and the scan.
   * Updates still buffered by the collab servers show once persisted (within their flush
   * interval). Concurrent requests for a project share one check and one scan.
   */
  private scan(projectId: string, rootDocId: string): Promise<RawUsage[]> {
    const cached = this.cache.get(projectId);
    if (cached && Date.now() - cached.checkedAt < this.config.ASSET_USAGES_FRESH_MS) {
      return Promise.resolve(cached.usages);
    }
    const running = this.inflight.get(projectId);
    if (running) return running;
    const check = (async () => {
      const version = await this.version(rootDocId);
      if (cached?.version === version) {
        this.remember(projectId, { ...cached, checkedAt: Date.now() });
        return cached.usages;
      }
      return this.rescan(projectId, rootDocId);
    })().finally(() => {
      this.inflight.delete(projectId);
    });
    this.inflight.set(projectId, check);
    return check;
  }

  /** Flushes the project's live documents, then scans what is persisted. */
  private async rescan(
    projectId: string,
    rootDocId: string,
    includeConfiguration = false,
  ): Promise<RawUsage[]> {
    const projectDocs = await this.db
      .select({ id: docs.id })
      .from(docs)
      .where(or(eq(docs.id, rootDocId), eq(docs.parentDocId, rootDocId)));
    await mapLimited(projectDocs, READ_CONCURRENCY, ({ id }) => this.flush(id));
    const version = await this.version(rootDocId);
    const sources = new Set(projectDocs.map(({ id }) => id));
    const root = await this.read(rootDocId);
    if (!root) throw new NotFoundError("Project document not found");
    const usages = await scanProject(projectDoc(root), rootDocId, async (docId) =>
      sources.has(docId) ? this.read(docId) : null,
    );
    // The panel navigates to canvas targets. Deletion checks also need configuration references.
    if (includeConfiguration) {
      const project = projectDoc(root);
      for (const face of readFontFaces(project)) {
        usages.push({
          target: { kind: "font", name: face.family },
          refs: [{ via: "id", assetId: face.id.toLowerCase() }],
        });
      }
      for (const { id, entry } of readImports(project)) {
        if (entry.kind === "css" || entry.kind === "esm")
          usages.push({
            target: { kind: "import", importId: id, name: entry.name ?? entry.kind },
            refs: [{ via: "id", assetId: entry.assetId.toLowerCase() }],
          });
      }
      return usages;
    }
    this.remember(projectId, { version, checkedAt: Date.now(), usages });
    return usages;
  }

  private remember(projectId: string, scan: CachedScan): void {
    this.cache.delete(projectId);
    this.cache.set(projectId, scan);
    if (this.cache.size > CACHE_SIZE) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
  }

  /**
   * The project's documents and, for each, its newest stored update or checkpoint: changes with
   * any update, and with a page or component source added or removed.
   */
  private async version(rootDocId: string): Promise<string> {
    const rows = await this.db
      .select({
        id: docs.id,
        // Qualified by hand: drizzle writes bare column names inside `sql`.
        upto: sql<string>`greatest(
          coalesce((select max(u.id) from doc_updates u where u.doc_id = docs.id), 0),
          coalesce((select max(c.upto_update_id) from doc_checkpoints c where c.doc_id = docs.id), 0)
        )::text`,
      })
      .from(docs)
      .where(or(eq(docs.id, rootDocId), eq(docs.parentDocId, rootDocId)))
      .orderBy(docs.id);
    return rows.map((row) => `${row.id}:${row.upto}`).join(",");
  }

  private async flush(docId: string): Promise<void> {
    try {
      await this.docFlush.flush(docId);
    } catch (error) {
      this.logger.warn(
        `Listing asset usages refused, ${docId} is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException("Live document state unavailable, retry");
    }
  }

  private async read(docId: string): Promise<Y.Doc | null> {
    const stored = await loadDocState(this.db, docId);
    if (!stored) return null;
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    return doc;
  }
}

/**
 * The asset references of a project: `readSource` gives a page or component source document of
 * the project (null for anything else, which is skipped).
 */
export async function scanProject(
  project: ProjectDocAccessor,
  rootDocId: string,
  readSource: (docId: string) => Promise<Y.Doc | null>,
): Promise<RawUsage[]> {
  const usages: RawUsage[] = [];
  const boardsJson: unknown = project.boards.toJSON();
  const boards = isRecord(boardsJson) ? boardsJson : {};
  const frames = new Map<string, { boardId: string; nodeId: string }>();
  for (const [boardId, board] of Object.entries(boards)) {
    if (!isRecord(board) || !isRecord(board.nodes)) continue;
    const boardName = stringOf(board.name) ?? "";
    for (const [nodeId, node] of Object.entries(board.nodes)) {
      if (!isRecord(node)) continue;
      const pageId = stringOf(node.pageId);
      if (node.type === "frame" && pageId !== null && !frames.has(pageId)) {
        frames.set(pageId, { boardId, nodeId });
      }
      const assetId = stringOf(node.assetId);
      if (node.type === "image" && assetId !== null) {
        usages.push({
          target: { kind: "image", boardId, boardName, nodeId },
          refs: [{ via: "id", assetId: assetId.toLowerCase() }],
        });
      }
    }
  }

  const pages: unknown = project.pages.toJSON();
  const pageEntries = Object.entries(isRecord(pages) ? pages : {}).filter(
    (entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]),
  );
  const pageRefs = await mapLimited(pageEntries, READ_CONCURRENCY, async ([pageId, page]) => {
    const refs: RawRef[] = [];
    for (const id of Array.isArray(page.attachments) ? page.attachments : []) {
      if (typeof id === "string") refs.push({ via: "attachment", assetId: id.toLowerCase() });
    }
    const sourceDocId = stringOf(page.sourceDocId);
    const source = sourceDocId === null ? null : await readSource(sourceDocId);
    const meta = Page.shape.meta.safeParse(page.meta);
    const text = source ? pageSourceDoc(source) : null;
    refs.push(
      ...collectAssetRefs({
        ...(text ? { html: text.get("html"), css: [text.get("css"), text.get("managedCss")] } : {}),
        ...(meta.success ? { meta: meta.data } : {}),
      }).map(refOf),
    );
    return { pageId, page, refs };
  });
  for (const { pageId, page, refs } of pageRefs) {
    if (refs.length === 0) continue;
    usages.push({
      target: {
        kind: "page",
        pageId,
        name: stringOf(page.name) ?? "",
        frame: frames.get(pageId) ?? null,
      },
      refs,
    });
  }

  const componentRefs = await mapLimited(
    readComponents(project),
    READ_CONCURRENCY,
    async (component) => {
      const source = await readSource(componentSourceDocId(rootDocId, component.id));
      const text = source ? componentSourceDoc(source) : null;
      const refs = collectAssetRefs({
        components: [
          { ...component, template: text?.get("template") ?? "", css: text?.get("css") ?? "" },
        ],
      }).map(refOf);
      return { component, refs };
    },
  );
  for (const { component, refs } of componentRefs) {
    if (refs.length === 0) continue;
    usages.push({
      target: { kind: "component", componentId: component.id, name: component.name },
      refs,
    });
  }

  const library: unknown = project.library.toJSON();
  const iconSets = isRecord(library) && isRecord(library.iconSets) ? library.iconSets : {};
  for (const [iconSetId, set] of Object.entries(iconSets)) {
    if (!isRecord(set) || !isRecord(set.icons)) continue;
    const refs = Object.values(set.icons)
      .filter((id): id is string => typeof id === "string")
      .map((id): RawRef => ({ via: "id", assetId: id.toLowerCase() }));
    if (refs.length > 0) {
      usages.push({ target: { kind: "iconSet", iconSetId, name: stringOf(set.name) ?? "" }, refs });
    }
  }
  return usages;
}

/** Usages per asset id, with aliases resolved to the assets they point at now. */
export function resolveUsages(
  scanned: readonly RawUsage[],
  aliases: ReadonlyMap<string, string>,
): Record<string, AssetUsageDto[]> {
  const out: Record<string, AssetUsageDto[]> = {};
  for (const { target, refs } of scanned) {
    const byAsset = new Map<string, Set<AssetUsageVia>>();
    for (const ref of refs) {
      const assetId = ref.via === "alias" ? aliases.get(ref.alias) : ref.assetId;
      if (assetId === undefined) continue;
      const via: AssetUsageVia =
        ref.via === "alias" ? `@${ref.alias}` : ref.via === "attachment" ? "attachment" : "id";
      const set = byAsset.get(assetId) ?? new Set<AssetUsageVia>();
      set.add(via);
      byAsset.set(assetId, set);
    }
    for (const [assetId, via] of byAsset) {
      (out[assetId] ??= []).push({ ...target, via: [...via].sort() });
    }
  }
  return out;
}
