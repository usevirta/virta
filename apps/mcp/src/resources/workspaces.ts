import { z } from "zod";
import { jsonContents } from "../tools/read/common";
import { workspaceOf } from "../tools/read/project";
import { defineResource, type ToolRegistry } from "../tools/registry";
import type { Db } from "@virta/schema/db";

/** `virta://workspaces`: the workspace the credential belongs to (a credential has exactly one). */
export function registerWorkspaceResources(registry: ToolRegistry, deps: { db: Db }): void {
  registry.registerResource(
    defineResource({
      name: "workspaces",
      uri: "virta://workspaces",
      title: "Workspaces",
      description: "The workspace the credential belongs to, with your role in it",
      mimeType: "application/json",
      variables: z.strictObject({}),
      read: async (uri, _variables, { actor }) =>
        jsonContents(uri, { workspaces: [await workspaceOf(deps.db, actor)] }),
    }),
  );
}
