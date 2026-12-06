import { DocId } from "@virta/schema";
import { z } from "zod";
import type { ApiClient } from "../app/api-client";
import type { PageSourcesApi } from "@virta/schema/ops";

const PageSourceResponse = z.object({ sourceDocId: DocId });

export function pageSourcesApi(api: Pick<ApiClient, "json">): PageSourcesApi {
  return {
    create: async (projectId) =>
      (await api.json("POST", `/projects/${projectId}/pages`, PageSourceResponse)).sourceDocId,
    duplicate: async (projectId, sourceDocId) =>
      (
        await api.json(
          "POST",
          `/projects/${projectId}/pages/${sourceDocId}/duplicate`,
          PageSourceResponse,
        )
      ).sourceDocId,
  };
}
