import { Page, FrameNode, type BoardId, type ProjectDocAccessor } from "@virta/schema";
import { useYValue } from "../../../collab/useYValue";

const PageFields = Page.pick({ name: true, sourceDocId: true });

export function useFrameOptions(project: ProjectDocAccessor, boardId: BoardId) {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const frames = useYValue(
    nodes?.y ?? null,
    () =>
      (nodes?.ids() ?? []).flatMap((id) => {
        const frame = FrameNode.safeParse(nodes?.get(id));
        return frame.success
          ? [
              {
                id,
                pageId: frame.data.pageId,
                frameName: frame.data.name,
              },
            ]
          : [];
      }),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  return (
    useYValue(
      project.pages.y,
      () =>
        (frames ?? []).map((frame) => {
          const page = PageFields.safeParse(project.pages.get(frame.pageId)).data;
          return { ...frame, pageName: page?.name ?? "", sourceDocId: page?.sourceDocId };
        }),
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ) ?? []
  );
}
