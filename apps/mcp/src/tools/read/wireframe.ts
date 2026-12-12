import { BoardId, FrameNode, NodeId, ShapeNode } from "@virta/schema";
import { buildWireframeReadModel, locateWireframe, wireframeSection } from "@virta/schema/ops";
import { z } from "zod";
import { defineTool, type ToolRegistry } from "../registry";
import { assertRead, jsonResult, ProjectIdInput } from "./common";
import { wireframeComponents } from "./libraries";
import { renderContent } from "./render";
import { projectTokens } from "./tokens";
import type { AgentApi } from "../../lib/agent-api";
import type { Db } from "@virta/schema/db";

export function registerWireframeRead(registry: ToolRegistry, deps: AgentApi & { db: Db }) {
  registry.register(
    defineTool({
      name: "wireframe.read",
      title: "Read a wireframe section",
      description:
        "Read screen sketches by breakpoint, layout, links, notes, brief, dataset, tokens, components and proposals, with a PNG of the section.",
      input: z.strictObject({
        projectId: ProjectIdInput,
        boardId: BoardId.optional(),
        sectionId: NodeId,
      }),
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ projectId, boardId: requestedBoard, sectionId }, ctx) => {
        const agent = await ctx.session(projectId);
        await assertRead(deps.db, agent);
        const project = await agent.project();
        const { boardId, nodes, meta } = locateWireframe(project, sectionId, requestedBoard);
        const ids = new Set<string>(meta.libraries);
        for (const id of nodes.ids()) {
          const node = nodes.at(id)?.y;
          if (!node?.has("component") || wireframeSection(node) !== sectionId) continue;
          const ref = ShapeNode.shape.component.safeParse(node.get("component")).data;
          if (ref) ids.add(ref.libraryId);
        }
        const components = await wireframeComponents(deps.db, projectId, agent.workspaceId, ids);
        const model = buildWireframeReadModel(project, sectionId, {
          boardId,
          ...components,
          collections: projectTokens(project).collections,
        });
        const pages = new Set(model.proposals.flatMap((p) => p.pages.map((page) => page.pageId)));
        const frames = new Map<
          string,
          { frameId: NodeId; pageId: string; breakpointId?: string }[]
        >();
        for (const id of nodes.ids()) {
          if (nodes.at(id)?.y.get("type") !== "frame") continue;
          const frame = FrameNode.safeParse(nodes.get(id)).data;
          if (!frame || frame.snapshotId !== null || !pages.has(frame.pageId)) continue;
          const group = frames.get(frame.pageId) ?? [];
          group.push({
            frameId: id,
            pageId: frame.pageId,
            breakpointId: frame.viewport.breakpointId,
          });
          frames.set(frame.pageId, group);
        }
        const comparisons = model.proposals.map((proposal) => ({
          proposalId: proposal.id,
          status: proposal.status,
          pages: proposal.pages.map((page) => ({
            ...page,
            detached: project.pages.get(page.pageId)?.origin?.detached,
            frames: frames.get(page.pageId) ?? [],
          })),
        }));
        const result = jsonResult({ ...model, boardId, comparisons });
        const image = await renderContent(deps, agent, ctx.signal, "board.render", {
          boardId,
          nodeId: sectionId,
        });
        return { ...result, content: [...result.content, ...image.content] };
      },
    }),
  );
}
