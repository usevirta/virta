import { libraries, workspaceMembers, type Db } from "@virta/schema/db";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { capped, jsonContents, MAX_STRUCTURE_ITEMS } from "../tools/read/common";
import { readableLibrary, versionComponents } from "../tools/read/libraries";
import { defineResource, type ToolRegistry } from "../tools/registry";

/** Most libraries `resources/list` enumerates. */
const LISTED_LIBRARIES = 100;

/**
 * `virta://libraries/{id}/components`: the components of a library of the credential's workspace
 * as projects see them, at its latest published version (drafts are not shown).
 */
export function registerLibraryResources(registry: ToolRegistry, deps: { db: Db }): void {
  registry.registerResource(
    defineResource({
      name: "library-components",
      uri: "virta://libraries/{id}/components",
      title: "Library components",
      description:
        "Components of a library at its latest published version: tag, props, slots and variant axes",
      mimeType: "application/json",
      variables: z.strictObject({ id: z.uuid() }),
      list: async ({ actor }) =>
        (
          await deps.db
            .select({ id: libraries.id, name: libraries.name })
            .from(libraries)
            // Only while the caller is still a member of the workspace, as direct reads check.
            .innerJoin(
              workspaceMembers,
              and(
                eq(workspaceMembers.workspaceId, libraries.workspaceId),
                eq(workspaceMembers.userId, actor.userId),
              ),
            )
            .where(
              and(eq(libraries.workspaceId, actor.workspaceId), eq(libraries.scope, "workspace")),
            )
            .orderBy(asc(libraries.name), asc(libraries.id))
            .limit(LISTED_LIBRARIES)
        ).map((library) => ({
          uri: `virta://libraries/${library.id}/components`,
          name: library.name,
        })),
      read: async (uri, { id }, { actor }) => {
        const library = await readableLibrary(deps.db, actor, id);
        const components = capped(
          library.version ? await versionComponents(deps.db, library.version) : [],
          MAX_STRUCTURE_ITEMS,
        );
        return jsonContents(uri, {
          id: library.id,
          name: library.name,
          scope: library.scope,
          version: library.version?.number ?? null,
          components: components.items,
          truncated: components.truncated,
        });
      },
    }),
  );
}
