import { NodeId, ShapeNode } from "@virta/schema";
import { libraries, type Db } from "@virta/schema/db";
import { buildWireframeReadModel, locateWireframe, wireframeSection } from "@virta/schema/ops";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { defineTool, type ToolRegistry } from "../registry";
import { assertRead, jsonResult, ProjectIdInput } from "./common";
import { linkedLibraryComponents } from "./libraries";
import { renderContent } from "./render";
import { projectTokens } from "./tokens";
import type { AgentApi } from "../../lib/agent-api";

export function registerWireframeRead(registry: ToolRegistry, deps: AgentApi & { db: Db }) {
  registry.register(
    defineTool({
      name: "wireframe.read",
      title: "Read a wireframe section",
      description:
        "Read screen sketches by breakpoint, layout, links, notes, brief, dataset, tokens, components and proposals, with a PNG of the section.",
      input: z.strictObject({ projectId: ProjectIdInput, sectionId: NodeId }),
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ projectId, sectionId }, ctx) => {
        const agent = await ctx.session(projectId);
        await assertRead(deps.db, agent);
        const project = await agent.project();
        const { boardId, nodes, meta } = locateWireframe(project, sectionId);
        const ids = new Set<string>(meta.libraries);
        for (const id of nodes.ids()) {
          const node = nodes.at(id)?.y;
          if (!node?.has("component") || wireframeSection(node) !== sectionId) continue;
          const ref = ShapeNode.shape.component.safeParse(node.get("component")).data;
          if (ref) ids.add(ref.libraryId);
        }
        // Local blocks may refer to either the project or its library row.
        ids.delete(projectId);
        const { db } = deps;
        const [own] = ids.size
          ? await db
              .select({ id: libraries.id })
              .from(libraries)
              .where(
                and(
                  eq(libraries.projectId, projectId),
                  eq(libraries.workspaceId, agent.workspaceId),
                ),
              )
              .limit(1)
          : [];
        if (own) ids.delete(own.id);
        const available = await linkedLibraryComponents(db, projectId, agent.workspaceId, ids);
        const model = buildWireframeReadModel(project, sectionId, {
          boardId,
          projectId,
          ...(own && { projectLibraryId: own.id }),
          linked: available.flatMap(({ library, component }) =>
            library.kind === "linked" ? [{ ...component, libraryId: library.id }] : [],
          ),
          collections: projectTokens(project).collections,
        });
        const result = jsonResult(model);
        const image = await renderContent(deps, agent, ctx.signal, "board.render", {
          boardId,
          nodeId: sectionId,
        });
        return { ...result, content: [...result.content, ...image.content] };
      },
    }),
  );
}
