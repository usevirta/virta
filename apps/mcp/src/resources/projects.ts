import { z } from "zod";
import { jsonContents } from "../tools/read/common";
import { listProjects, projectStructure } from "../tools/read/project";
import { defineResource, type ToolRegistry } from "../tools/registry";
import type { Db } from "@virta/schema/db";

/** Most projects `resources/list` enumerates; `project.list` pages through all of them. */
const LISTED_PROJECTS = 100;

export const ProjectVariables = z.strictObject({ id: z.uuid() });

/** `virta://projects/{id}`: the structure of a project, as `project.get` returns it. */
export function registerProjectResources(registry: ToolRegistry, deps: { db: Db }): void {
  registry.registerResource(
    defineResource({
      name: "project",
      uri: "virta://projects/{id}",
      title: "Project",
      description: "Structure of a project: breakpoints, boards, pages and the libraries it uses",
      mimeType: "application/json",
      variables: ProjectVariables,
      list: async ({ actor }) =>
        (await listProjects(deps.db, actor, { limit: LISTED_PROJECTS })).projects.map(
          (project) => ({ uri: `virta://projects/${project.id}`, name: project.name }),
        ),
      read: async (uri, { id }, { session }) =>
        jsonContents(uri, await projectStructure(deps.db, await session(id))),
    }),
  );
}
