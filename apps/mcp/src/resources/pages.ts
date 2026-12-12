import { PageId } from "@virta/schema";
import { z } from "zod";
import { found, jsonContents } from "../tools/read/common";
import { readSource } from "../tools/read/sources";
import { defineResource, type ToolRegistry } from "../tools/registry";
import type { Db } from "@virta/schema/db";

type PageField = "html" | "css" | "js" | "managedCss";

/**
 * `virta://projects/{id}/pages/{pageId}`: a page's metadata and its sources (html, css, js and
 * the visual editor's managedCss), live. Very long sources are clipped and listed in `truncated`.
 */
export function registerPageResources(registry: ToolRegistry, deps: { db: Db }): void {
  registry.registerResource(
    defineResource({
      name: "page",
      uri: "virta://projects/{id}/pages/{pageId}",
      title: "Page",
      description: "A page's metadata and sources: html (with data-vid), css, js and managedCss",
      mimeType: "application/json",
      variables: z.strictObject({ id: z.uuid(), pageId: PageId }),
      read: async (uri, { id, pageId }, { session }) => {
        const agent = await session(id);
        const page = found((await agent.project()).pages.get(pageId), "Page");
        const source = found(
          await readSource<PageField>(deps.db, agent, "page", page.sourceDocId),
          "Page source",
        );
        return jsonContents(uri, {
          id: pageId,
          name: page.name,
          kind: page.kind,
          meta: page.meta,
          attachments: page.attachments,
          ...source.fields,
          baseHash: source.baseHash,
          truncated: source.truncated,
        });
      },
    }),
  );
}
