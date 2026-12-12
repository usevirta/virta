import { useEffect, useState } from "react";
import { useApi } from "../../app/api-context";
import { componentsApi } from "./components-api";
import type { ComponentId } from "@virta/schema";

/**
 * Instances of a component in the project, counted by the API (every page and component, opened
 * or not); null while unknown, when the count failed, or without a project (a library draft). Counted again when the tag changes.
 */
export function useInstanceCount(
  projectId: string | null,
  componentId: ComponentId,
  tag: string | null,
): number | null {
  const api = useApi();
  const [count, setCount] = useState<{ tag: string; count: number } | null>(null);
  useEffect(() => {
    if (tag === null || projectId === null) return;
    let live = true;
    componentsApi(api)
      .instances(projectId, componentId)
      .then(
        (instances) => {
          if (live) setCount({ tag, count: instances });
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [api, projectId, componentId, tag]);
  return count !== null && count.tag === tag ? count.count : null;
}
