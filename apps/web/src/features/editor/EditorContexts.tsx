import { TextLockContext, type TextLockScope } from "../../canvas/text-editing/cooperative-lock";
import { TextEditContext, type TextEditStore } from "../../canvas/whiteboard/text-edit";
import { ProjectDocIdContext, SubdocPoolContext } from "../../collab/usePageSource";
import { HistoryContext } from "../versions/HistoryPanel";
import type { ComponentProps, ReactNode } from "react";

type Props = {
  /** `docs.id` of the project root document. */
  projectDocId: string;
  subdocs: ComponentProps<typeof SubdocPoolContext>["value"];
  textLocks: TextLockScope | null;
  edits: TextEditStore;
  history: ComponentProps<typeof HistoryContext>["value"];
  children: ReactNode;
};

/**
 * Contexts of the open project for everything in the editor shell (board, panels): its root
 * document id, page and component source subdocuments, and the cooperative text locks and in-place
 * text editor of whiteboard nodes.
 */
export function EditorContexts({
  projectDocId,
  subdocs,
  textLocks,
  edits,
  history,
  children,
}: Props) {
  return (
    <ProjectDocIdContext value={projectDocId}>
      <SubdocPoolContext value={subdocs}>
        <TextLockContext value={textLocks}>
          <TextEditContext value={edits}>
            <HistoryContext value={history}>{children}</HistoryContext>
          </TextEditContext>
        </TextLockContext>
      </SubdocPoolContext>
    </ProjectDocIdContext>
  );
}
