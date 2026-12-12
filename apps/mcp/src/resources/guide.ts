import { z } from "zod";
import { budgeted, capped, MAX_STRUCTURE_ITEMS } from "../tools/read/common";
import { libraryComponents } from "../tools/read/libraries";
import { projectTokens, variablesOf } from "../tools/read/tokens";
import { defineResource, type ToolRegistry } from "../tools/registry";
import { MAX_RESOURCE_VARIABLES } from "./tokens";
import type { Db } from "@virta/schema/db";

const instructions = `Use project.list and project.get to find boards and pages. Inspect board.get, flow.list, snapshot.list and snapshot.get with read access. Read virta://projects/{id}/pages/{pageId} for the page name, kind, metadata, attachments and sources. HTML is body content, CSS and JS are authored sources, and managedCss holds visual editor rules.

Create a version in Virta before large changes. page.create and page.update need write scope and project edit permission. Writing sources also needs lock scope. page.update takes a temporary lock. For a sequence, use page.lock, keep the same session active for renewal, then call page.unlock. A locked result identifies the holder. For a patch, pass the page's baseHash and a unified diff per changed source field. On conflict, read the page again.

Preserve existing data-vid attributes. Leave new elements without vids so the server can assign them. Review orphaned_refs before retrying with force. Editing a generated page detaches it from its wireframe.

Use var(--…) for tokenized values and report values the tokens do not cover. Inspect modes and styles with tokens.get. Prefer available components and inspect their contracts with component.list and component.get. Reference assets as asset://<id> or asset://@<alias>.`;

export function registerGuideResource(registry: ToolRegistry, { db }: { db: Db }) {
  registry.registerResource(
    defineResource({
      name: "guide",
      uri: "virta://projects/{id}/guide",
      title: "Project editing guide",
      description: "Page editing instructions and the project's token and component catalog",
      mimeType: "text/plain",
      variables: z.strictObject({ id: z.uuid() }),
      read: async (uri, { id }, { session }) => {
        const agent = await session(id);
        const project = await agent.project();
        const tokens = capped(
          variablesOf(projectTokens(project))
            .map((variable) => variable.cssName)
            .sort(),
          MAX_RESOURCE_VARIABLES,
        );
        const components = capped(
          (await libraryComponents(db, project, id, agent.workspaceId)).sort((a, b) =>
            a.component.tag.localeCompare(b.component.tag),
          ),
          MAX_STRUCTURE_ITEMS,
        );
        const contracts = components.items.map(({ component }) => ({
          tag: component.tag,
          props: component.props.map((prop) => prop.name),
          slots: component.slots.map((slot) => slot.name),
        }));
        return [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text:
              instructions +
              "\n\nProject catalog\n" +
              budgeted({
                tokens: tokens.items,
                components: contracts,
                truncated: tokens.truncated || components.truncated,
              }),
          },
        ];
      },
    }),
  );
}
