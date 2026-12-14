import { PageId } from "@virta/schema";
import { z } from "zod";
import { defineTool, type ToolRegistry, type ToolContext } from "../registry";
import { assertRead, found, jsonResult, ProjectIdInput } from "./common";
import { readSource } from "./sources";
import type { Db } from "@virta/schema/db";

type PageField = "html" | "css" | "js" | "managedCss";
export async function readPage(
  deps: { db: Db },
  projectId: string,
  pageId: PageId,
  { session }: ToolContext,
) {
  const agent = await session(projectId);
  await assertRead(deps.db, agent);
  const page = found((await agent.project()).pages.get(pageId), "Page");
  const source = found(
    await readSource<PageField>(deps.db, agent, "page", page.sourceDocId),
    "Page source",
  );
  return {
    id: pageId,
    name: page.name,
    kind: page.kind,
    meta: page.meta,
    datasets: page.datasets,
    deterministic: page.deterministic,
    allowFrames: page.allowFrames === true,
    attachments: page.attachments,
    ...source.fields,
    baseHash: source.baseHash,
    truncated: source.truncated,
  };
}
export function registerPageReads(registry: ToolRegistry, deps: { db: Db }) {
  registry.register(
    defineTool({
      name: "page.get",
      title: "Get page sources",
      description:
        "Read live HTML with data-vid, CSS, JS, managedCss and the baseHash for updates. Check truncated before replacing sources.",
      permission: "read",
      annotations: { readOnlyHint: true },
      input: z.strictObject({ projectId: ProjectIdInput, pageId: PageId }),
      handler: async ({ projectId, pageId }, ctx) =>
        jsonResult(await readPage(deps, projectId, pageId, ctx)),
    }),
  );
}
