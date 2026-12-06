import { z } from "zod";
import { transact, type PageId, type ProjectDocAccessor } from "../index";

/**
 * Example values of a template page (03 · Template pages): `Page.datasets` maps a dataset name to
 * the values of its `{{keys}}`. Each dataset is one entry, written as a whole (last writer wins per
 * dataset); `FrameNode.dataset` names the one a frame shows.
 */
export type DatasetValues = Record<string, unknown>;
export type PageDataset = { name: string; values: DatasetValues };

const Values = z.record(z.string(), z.unknown());

/** Longest dataset name accepted. */
export const MAX_DATASET_NAME = 80;

/**
 * The datasets of a page, by name (sorted): entries that are not objects (a bad peer, an older
 * client) are skipped at read time and left in the document.
 */
export function readPageDatasets(project: ProjectDocAccessor, pageId: PageId): PageDataset[] {
  const record = project.pages.at(pageId)?.record("datasets");
  if (!record) return [];
  const datasets: PageDataset[] = [];
  for (const name of record.ids()) {
    const parsed = Values.safeParse(record.get(name));
    if (parsed.success) datasets.push({ name, values: parsed.data });
  }
  return datasets.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The dataset a frame shows: the one it names, or the page's first when it names none or one that
 * no longer exists (read-time fallback, nothing is written); null when the page has none.
 */
export function frameDataset(
  datasets: readonly PageDataset[],
  chosen: string | undefined,
): PageDataset | null {
  return datasets.find((dataset) => dataset.name === chosen) ?? datasets[0] ?? null;
}

export function validDatasetName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_DATASET_NAME && trimmed === name;
}

export type DatasetChanges = {
  /** Datasets to create or replace, by name. */
  set?: Readonly<Record<string, DatasetValues>>;
  /** Dataset names to remove. */
  remove?: readonly string[];
  /** Renamed datasets, old name to new name: frames showing the old one follow the new one. */
  rename?: Readonly<Record<string, string>>;
};

/**
 * Writes dataset changes of a page in one user transaction (one undo step). Only the named
 * datasets are touched, so concurrent edits of other datasets are kept. Frames naming a removed
 * dataset fall back to the first one when read. False when the page is gone or a name is invalid.
 */
export function savePageDatasets(
  project: ProjectDocAccessor,
  pageId: PageId,
  changes: DatasetChanges,
): boolean {
  const record = project.pages.at(pageId)?.record("datasets");
  if (!record) return false;
  const set = Object.entries(changes.set ?? {});
  if (!set.every(([name, values]) => validDatasetName(name) && Values.safeParse(values).success)) {
    return false;
  }
  const rename = new Map(Object.entries(changes.rename ?? {}));
  transact(project.doc, "user", () => {
    for (const name of changes.remove ?? []) {
      if (record.has(name)) record.delete(name, "user");
    }
    for (const [name, values] of set) record.set(name, values, "user");
    if (rename.size > 0) renameFrameDatasets(project, pageId, rename);
  });
  return true;
}

/** Points the frames of `pageId` that show a renamed dataset at its new name. */
function renameFrameDatasets(
  project: ProjectDocAccessor,
  pageId: PageId,
  rename: ReadonlyMap<string, string>,
): void {
  for (const boardId of project.boards.ids()) {
    const nodes = project.boards.at(boardId)?.record("nodes");
    if (!nodes) continue;
    for (const id of nodes.ids()) {
      const node = nodes.at(id)?.y;
      if (node?.get("type") !== "frame" || node.get("pageId") !== pageId) continue;
      const current = node.get("dataset");
      const next = typeof current === "string" ? rename.get(current) : undefined;
      if (next !== undefined && validDatasetName(next)) node.set("dataset", next);
    }
  }
}
