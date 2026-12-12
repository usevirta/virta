import { DocId, type ComponentId, type ComponentSource } from "@virta/schema";
import { z } from "zod";
import type { ApiClient } from "../../app/api-client";

const SourceResponse = z.object({ sourceDocId: DocId });
const InstancesResponse = z.object({ instances: z.number().int().nonnegative() });
const InstanceCountsResponse = z.record(z.string(), z.number().int().nonnegative());

/** The component endpoints of the API (07 · Component). */
export type ComponentsApi = {
  /**
   * Creates the source subdocument of a new component whose id the client picked, before the
   * component is written in the project library (idempotent): empty, or holding `source` (a copy
   * of a master).
   */
  create: (projectId: string, componentId: ComponentId, source?: ComponentSource) => Promise<DocId>;
  /** Instances of the component across every page and component of the project. */
  instances: (projectId: string, componentId: ComponentId) => Promise<number>;
  /**
   * Instances of every component of the project, by component id, counted in one pass (the
   * browser revalidates with the etag, so an unchanged project costs no recount).
   */
  instanceCounts: (projectId: string) => Promise<Record<string, number>>;
};

export function componentsApi(api: Pick<ApiClient, "json">): ComponentsApi {
  return {
    create: async (projectId, componentId, source) =>
      (
        await api.json("POST", `/projects/${projectId}/components`, SourceResponse, {
          componentId,
          ...(source === undefined ? {} : { source }),
        })
      ).sourceDocId,
    instances: async (projectId, componentId) =>
      (
        await api.json(
          "GET",
          `/projects/${projectId}/components/${componentId}/instances`,
          InstancesResponse,
        )
      ).instances,
    instanceCounts: (projectId) =>
      api.json("GET", `/projects/${projectId}/components/instance-counts`, InstanceCountsResponse),
  };
}
