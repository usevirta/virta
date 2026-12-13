import { Anchor, CommentBody, type ProjectDocAccessor } from "@virta/schema";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { useApiResource } from "../../app/use-api-resource";
import { orphanRegistry } from "../../doc/orphans";
import type { ProjectEventSource } from "../../canvas/frame/asset-alias-events";
import type { CommentPick } from "../../canvas/frame/FrameHost";

const ThreadList = z.array(
  z.object({
    id: z.uuid(),
    anchor: Anchor,
    status: z.enum(["open", "resolved"]),
    creatorName: z.string(),
    authorKind: z.enum(["user", "agent"]).nullable(),
    createdAt: z.string().optional(),
    mentioned: z.boolean().optional(),
    participated: z.boolean().optional(),
    latest: z
      .object({
        body: CommentBody,
        at: z.string(),
        name: z.string(),
        names: z.record(z.string(), z.string()).nullable(),
      })
      .nullish(),
    count: z.number().int(),
    unread: z.boolean(),
  }),
);
export type ThreadSummary = z.infer<typeof ThreadList>[number] & { number?: number };

// Number the entire project before board, status, and viewer filters or activity sorting.
export function numberThreads(threads: ThreadSummary[]): ThreadSummary[] {
  const ordered = [...threads].sort(
    (a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id),
  );
  const numbers = new Map(ordered.map((thread, index) => [thread.id, index + 1]));
  return threads.map((thread) => ({ ...thread, number: numbers.get(thread.id) }));
}
const EMPTY: ThreadSummary[] = [];
export const CommentFrames = createContext<{
  pickers: Map<string, CommentPick>;
  tracked: Set<string>;
  active: boolean;
} | null>(null);
export function useCommentFrame(id: string) {
  const frames = useContext(CommentFrames);
  const pickers = frames?.pickers;
  const register = useCallback(
    (pick: CommentPick | null) => {
      if (pick) pickers?.set(id, pick);
      else pickers?.delete(id);
    },
    [id, pickers],
  );
  return { register, track: frames?.active || !!frames?.tracked.has(id) };
}

export function useCommentMode(
  project: ProjectDocAccessor | null,
  projectId: string,
  events: ProjectEventSource | null,
  active: boolean,
) {
  const [showResolved, setShowResolved] = useState(false);
  const path = `/projects/${projectId}/threads`;
  const { resource, reload } = useApiResource(project ? path : null, ThreadList);
  const data = resource.status === "ready" ? resource.data : EMPTY;
  const threads = useMemo(() => numberThreads(data), [data]);
  const frames = useMemo(() => new Map<string, CommentPick>(), []);
  const context = useMemo(
    () => ({
      active,
      pickers: frames,
      tracked: new Set(
        threads.flatMap(({ anchor }) => (anchor.kind === "element" ? [anchor.frameId] : [])),
      ),
    }),
    [active, frames, threads],
  );
  useEffect(
    () =>
      events?.((event) => {
        if (event.type === "resync" || (event.type === "thread" && event.action !== "reaction"))
          reload();
      }),
    [events, reload],
  );
  useEffect(() => {
    if (!project) return;
    return orphanRegistry.register({
      kind: "comment",
      subscribe(source, notify) {
        if (source.doc !== project.doc) return () => undefined;
        source.boards.y.observeDeep(notify);
        return () => source.boards.y.unobserveDeep(notify);
      },
      find(query) {
        if (query.project.doc !== project.doc) return [];
        return threads.flatMap(({ id, anchor: a }) => {
          if (a.kind !== "element" || !query.lostVids.has(a.vid)) return [];
          const frame = project.boards.at(a.boardId)?.record("nodes")?.at(a.frameId)?.y;
          return frame?.get("pageId") === query.pageId
            ? [{ kind: "comment", id, boardId: a.boardId, vid: a.vid }]
            : [];
        });
      },
    });
  }, [project, threads]);
  return {
    context,
    showResolved,
    setShowResolved,
    threads,
    reload,
    path,
    error: resource.status === "error" ? resource.error : null,
  };
}
