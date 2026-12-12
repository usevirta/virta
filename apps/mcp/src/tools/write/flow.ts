import { BoardId, Flow, FlowId, type ProjectDocAccessor } from "@virta/schema";
import {
  createFlow,
  deleteFlow,
  FLOW_DEFAULTS,
  readFlow,
  readFrameNode,
  updateFlow,
} from "@virta/schema/ops";
import { z } from "zod";
import { found, jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { changeProject, checkSize, invalid, writeHints } from "./common";
import type { Db } from "@virta/schema/db";

const target = { projectId: ProjectIdInput, boardId: BoardId };
const fields = Flow.omit({ id: true })
  .extend({
    from: Flow.shape.from.strict(),
    to: z.union([Flow.shape.to.options[0].strict(), Flow.shape.to.options[1].strict()]),
    triggerParams: Flow.shape.triggerParams.unwrap().strict().optional(),
  })
  .strict()
  .partial();
function references(
  root: ProjectDocAccessor,
  boardId: BoardId,
  flow: Pick<Flow, "from" | "to" | "wireframeConnectorId">,
) {
  found(readFrameNode(root, boardId, flow.from.frameId), "Source frame");
  if ("frameId" in flow.to) found(readFrameNode(root, boardId, flow.to.frameId), "Target frame");
  if (
    flow.wireframeConnectorId &&
    root.boards.at(boardId)?.record("nodes")?.at(flow.wireframeConnectorId)?.get("type") !==
      "connector"
  )
    throw invalid("Missing flow connector");
}

export function registerFlowWrites(registry: ToolRegistry, { db }: { db: Db }) {
  registry.register(
    defineTool({
      name: "flow.create",
      title: "Create a flow",
      description: "Link a frame element to a target with a prototype interaction.",
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({ ...target, flow: fields.required({ from: true, to: true }) }),
      handler: async ({ projectId, boardId, flow }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            checkSize(flow);
            references(root, boardId, flow);
            const flowId = createFlow(root, boardId, { ...FLOW_DEFAULTS, ...flow }, "agent");
            if (!flowId) throw invalid("Invalid flow");
            return { flowId };
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "flow.update",
      title: "Update a flow",
      description: "Patch fields of a prototype interaction.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({ ...target, flowId: FlowId, flow: fields }),
      handler: async ({ projectId, boardId, flowId, flow }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            checkSize(flow);
            const current = found(readFlow(root, boardId, flowId), "Flow");
            references(root, boardId, { ...current, ...flow });
            updateFlow(root, boardId, flowId, flow, "agent");
            return { flowId };
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "flow.delete",
      title: "Delete a flow",
      description: "Remove a prototype interaction from its board.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({ ...target, flowId: FlowId }),
      handler: async ({ projectId, boardId, flowId }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            found(readFlow(root, boardId, flowId), "Flow");
            deleteFlow(root, boardId, flowId, "agent");
            return { flowId };
          }),
        ),
    }),
  );
}
