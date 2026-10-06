import { Page, type PageKind, type PageId, type ProjectDocAccessor } from "@virta/schema";
import type { IconName } from "../../ui";

export type PageSummary = { id: PageId; name: string; kind: PageKind };

export const PAGE_ICON: Record<PageKind, IconName> = {
  screen: "page",
  email: "mail",
  fragment: "layoutBlock",
};

/** Pages come from peers, so each entry is validated; invalid ones are skipped. Sorted by name. */
export function readPages(project: ProjectDocAccessor): PageSummary[] {
  const pages: PageSummary[] = [];
  for (const id of project.pages.ids()) {
    const parsed = Page.safeParse(project.pages.get(id));
    if (parsed.success) pages.push({ id, name: parsed.data.name, kind: parsed.data.kind });
  }
  return pages.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function samePages(a: readonly PageSummary[], b: readonly PageSummary[]): boolean {
  return (
    a.length === b.length &&
    a.every((page, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        page.id === other.id &&
        page.name === other.name &&
        page.kind === other.kind
      );
    })
  );
}

/** Lower case without diacritics, for search. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function filterPages(pages: readonly PageSummary[], query: string): PageSummary[] {
  const needle = fold(query.trim());
  return needle === "" ? [...pages] : pages.filter((page) => fold(page.name).includes(needle));
}

/** A name no page uses yet: "Page 1", "Page 2", ... */
export function nextPageName(pages: readonly PageSummary[]): string {
  const taken = new Set(pages.map((page) => page.name));
  for (let n = pages.length + 1; ; n++) {
    if (!taken.has(`Page ${n}`)) return `Page ${n}`;
  }
}
