import { PageId } from "@virta/schema";
import { z } from "zod";

/** Custom MIME type of a page dragged from the pages panel onto the board. */
export const PAGE_DRAG_TYPE = "application/x-virta-page";

export const PageDragPayload = z.object({ pageId: PageId, projectId: z.string().min(1) });
export type PageDragPayload = z.infer<typeof PageDragPayload>;

type Transfer = Pick<DataTransfer, "setData" | "getData" | "types">;

export function encodePageDrag(payload: PageDragPayload): string {
  return JSON.stringify(PageDragPayload.parse(payload));
}

/** The payload of a drag, or null when the text is not a page payload (drops come from anywhere). */
export function decodePageDrag(text: string): PageDragPayload | null {
  try {
    const parsed = PageDragPayload.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function setPageDrag(transfer: Pick<DataTransfer, "setData">, payload: PageDragPayload) {
  transfer.setData(PAGE_DRAG_TYPE, encodePageDrag(payload));
}

/** True while a page is being dragged; `getData` is empty during dragover, so this checks the types. */
export function hasPageDrag(transfer: Pick<DataTransfer, "types">): boolean {
  return Array.from(transfer.types).includes(PAGE_DRAG_TYPE);
}

export function getPageDrag(transfer: Pick<Transfer, "getData">): PageDragPayload | null {
  return decodePageDrag(transfer.getData(PAGE_DRAG_TYPE));
}
