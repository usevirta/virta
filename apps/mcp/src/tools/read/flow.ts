import { BoardId, Flow, NodeId, StartingPoint, type ProjectDocAccessor } from "@virta/schema";
import { z } from "zod";
import { defineTool, type ToolRegistry } from "../registry";
import { boardName } from "./board";
import {
  capped,
  CursorInput,
  jsonResult,
  limitInput,
  MAX_STRUCTURE_ITEMS,
  pageOf,
  paging,
  ProjectIdInput,
  type Paging,
} from "./common";

/** Valid entries of one of a board's records (entries come from peers, so each is checked). */
function entries<T>(
  project: ProjectDocAccessor,
  boardId: string,
  key: "flows" | "startingPoints",
  schema: z.ZodType<T>,
): T[] {
  const record = project.boards.at(boardId as BoardId)?.record(key);
  return (record?.ids() ?? []).flatMap((id) => {
    const parsed = schema.safeParse(record?.get(id));
    return parsed.success ? [parsed.data] : [];
  });
}

/** Starting points in the board's list order: those without an order first, then by id. */
function byOrderThenId(a: StartingPoint, b: StartingPoint): number {
  const left = a.order ?? Number.NEGATIVE_INFINITY;
  const right = b.order ?? Number.NEGATIVE_INFINITY;
  if (left !== right) return left < right ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

const touches = (flow: Flow, frameId: string) =>
  flow.from.frameId === frameId || ("frameId" in flow.to && flow.to.frameId === frameId);

/**
 * The prototype flows of a board (12 · Tools, `flow.list`), optionally those leaving or reaching
 * one frame, paged by flow id. The first page also lists the board's starting points, up to
 * `MAX_STRUCTURE_ITEMS` (`startingPointsTruncated` when more).
 */
export function flowPage(
  project: ProjectDocAccessor,
  boardId: string,
  page: Paging,
  filters: { frameId?: string | undefined },
) {
  const name = boardName(project, boardId);
  const { frameId } = filters;
  const flows = entries(project, boardId, "flows", Flow).filter(
    (flow) => frameId === undefined || touches(flow, frameId),
  );
  const selected = pageOf(page, flows, (flow) => flow.id);
  const starts =
    page.after === null
      ? capped(
          entries(project, boardId, "startingPoints", StartingPoint)
            .filter((start) => frameId === undefined || start.frameId === frameId)
            .sort(byOrderThenId),
          MAX_STRUCTURE_ITEMS,
        )
      : null;
  return {
    board: { id: boardId, name },
    total: flows.length,
    flows: selected.items,
    ...(starts === null
      ? {}
      : {
          startingPoints: starts.items.map((start) => ({
            id: start.id,
            name: start.name,
            frameId: start.frameId,
            ...(start.description === undefined ? {} : { description: start.description }),
          })),
          startingPointsTruncated: starts.truncated,
        }),
    nextCursor: selected.nextCursor,
  };
}

export function registerFlowTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: "flow.list",
      title: "List flows",
      description:
        "Prototype flows of a board: source frame and element (vid), trigger, target, presentation and animation; optionally only those leaving or reaching a frame. The first page also lists the starting points. Paged: pass nextCursor back as cursor.",
      input: z.strictObject({
        projectId: ProjectIdInput,
        boardId: BoardId.describe("Board id"),
        frameId: NodeId.describe("Only flows leaving or reaching this frame").optional(),
        cursor: CursorInput.optional(),
        limit: limitInput(100, 500),
      }),
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ projectId, boardId, frameId, cursor, limit }, { session }) => {
        // The cursor is checked before anything is read.
        const page = paging("flows", [projectId, boardId, frameId ?? null], { cursor, limit });
        const project = await (await session(projectId)).project();
        return jsonResult(flowPage(project, boardId, page, { frameId }));
      },
    }),
  );
}
