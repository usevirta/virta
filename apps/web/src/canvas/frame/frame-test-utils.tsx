import { RESET_CSS, snapshotAttribute } from "@virta/render/parts";
import {
  addPage,
  DocId,
  NodeId,
  PageId,
  type FrameNode,
  type ProjectDocAccessor,
} from "@virta/schema";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { inject } from "vitest";
import { render } from "vitest-browser-react";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { ProjectDocIdContext, SubdocPoolContext } from "../../collab/usePageSource";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { NodeLayer } from "../NodeLayer";
import { ThumbnailScopeContext, type ThumbnailScope } from "./thumbnail-cache";
import type { FrameDocumentInput } from "./FrameHost";
import type { ReactNode } from "react";

export const PAGE = PageId.parse("page00000001");
export const SOURCE = DocId.parse("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
/** The project root document id the frames see (component sources derive from it). */
export const PROJECT_DOC = DocId.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
export const FRAME = NodeId.parse("frame0000001");
/** The signed-in user and project frames render for. */
export const TEST_SCOPE: ThumbnailScope = {
  userId: "user-1",
  workspaceId: "workspace-1",
  projectId: "project-1",
};

/**
 * A frame document with the runtime inlined, laid out like `composeFrameDocument`'s: with a
 * snapshot, the snapshot engine comes first (inlined too, unless `withEngine` is false).
 */
export function inlineRuntimeDocument(
  runtime: string,
  { source, snapshot }: FrameDocumentInput,
  withEngine = true,
): string {
  const script = (code: string) => code.replace(/<\/(script)/gi, "<\\/$1");
  const engine =
    snapshot && withEngine ? `<script>${script(inject("snapshotEngineBundle"))}</script>` : "";
  return [
    `<!doctype html><html${snapshot ? snapshotAttribute(snapshot) : ""}><head><meta charset='utf-8'>`,
    engine,
    `<script>${script(runtime)}</script>`,
    `<style data-virta-sheet="reset">${RESET_CSS}</style>`,
    `<style data-virta-sheet="page">${source.css}</style>`,
    `<style data-virta-sheet="managed">${source.managedCss}</style>`,
    `</head><body>${source.html}`,
    source.js ? `<script type="module">${script(source.js)}</script>` : "",
    "</body></html>",
  ].join("");
}

/** Renders a board with one frame showing a page whose source the test writes. */
export async function renderFrame(
  patch: Partial<FrameNode> = {},
  wrap?: (project: ProjectDocAccessor, nodes: ReactNode) => ReactNode,
) {
  return renderFrames([frame(FRAME, { name: "Home", pageId: PAGE, x: 40, y: 60, ...patch })], wrap);
}

/** Renders a board with the given frames, all showing pages whose source the test writes. */
export async function renderFrames(
  frames: FrameNode[],
  wrap?: (project: ProjectDocAccessor, nodes: ReactNode) => ReactNode,
) {
  const project = projectWith(frames);
  addPage(
    project,
    {
      id: PAGE,
      name: "Pricing",
      sourceDocId: SOURCE,
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: false,
    },
    "system",
  );
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const pool = createSubdocPool(collab.connect().openSubdoc, { graceMs: 100 });
  const layer = (
    <ThumbnailScopeContext value={TEST_SCOPE}>
      <NodeLayer project={project} boardId={BOARD} />
    </ThumbnailScopeContext>
  );
  const screen = await render(
    <ProjectDocIdContext value={PROJECT_DOC}>
      <SubdocPoolContext value={pool}>{wrap ? wrap(project, layer) : layer}</SubdocPoolContext>
    </ProjectDocIdContext>,
  );
  const node = project.boards
    .at(BOARD)
    ?.record("nodes")
    ?.at(frames[0]?.id ?? FRAME)?.y;
  if (!node) throw new Error("The frame node is missing");
  /** Writes page source fields as the lock holder's collab server would deliver them. */
  const write = (fields: Partial<FrameDocumentInput["source"]>) => {
    const doc = collab.subdoc(SOURCE);
    if (!doc) throw new Error("The page source is not open");
    doc.transact(() => {
      for (const [field, value] of Object.entries(fields)) {
        const text = doc.getText(field);
        text.delete(0, text.length);
        text.insert(0, value);
      }
    });
  };
  const card = () => document.querySelector<HTMLElement>(`[data-node-id=${FRAME}] .nd-frame`);
  const iframe = () => document.querySelector<HTMLIFrameElement>(`[data-node-id=${FRAME}] iframe`);
  return { project, node, collab, screen, write, card, iframe };
}
