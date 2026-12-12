import type { PresentTarget } from "../../canvas/prototype/prototype-store";

/** Only carry the restart target. Project access is resolved afresh on every visit. */
export function prototypePath(projectId: string, boardId: string, target: PresentTarget) {
  const params = new URLSearchParams({ frame: target.frameId });
  if (target.startId) params.set("start", target.startId);
  return `/p/${encodeURIComponent(projectId)}/proto/${encodeURIComponent(boardId)}?${params}`;
}
