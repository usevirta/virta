import { PageId } from "@virta/schema";
import { z } from "zod";
import { jsonContents } from "../tools/read/common";
import { readPage } from "../tools/read/page";
import { defineResource, type ToolRegistry } from "../tools/registry";
import type { Db } from "@virta/schema/db";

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
      read: async (uri, { id, pageId }, ctx) =>
        jsonContents(uri, await readPage(deps, id, pageId, ctx)),
    }),
  );
}
