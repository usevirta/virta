import { useEffect } from "react";
import { useApiResource } from "../../app/use-api-resource";
import { linkedLibrariesStore } from "../../canvas/frame/linked-libraries";
import { LinkedLibrariesSchema, linksPath } from "./libraries-api";
import type { ProjectDocState } from "../../collab/useProjectDoc";
import type { ProjectDocAccessor } from "@virta/schema";

const listeners = new Map<string, Set<() => void>>();

/** Tells the open editor of `projectId` that its links changed (linked, unlinked, accepted). */
export function notifyLinksChanged(projectId: string): void {
  for (const listener of [...(listeners.get(projectId) ?? [])]) listener();
}

/**
 * Loads the content of the project's linked workspace libraries (M5-12) into the store frames
 * read it from (`useLinkedLibraries`), and again whenever its links change. Renders nothing.
 */
export function LinkedLibrariesLoader({
  projectId,
  project,
  events,
}: {
  projectId: string;
  project: ProjectDocAccessor;
  events?: ProjectDocState["events"];
}) {
  const { resource, reload } = useApiResource(
    `${linksPath(projectId)}/content`,
    LinkedLibrariesSchema,
  );

  useEffect(
    () =>
      events?.((event) => {
        if (event.type === "resync") reload();
      }),
    [events, reload],
  );

  useEffect(() => {
    const set = listeners.get(projectId) ?? new Set();
    set.add(reload);
    listeners.set(projectId, set);
    return () => {
      set.delete(reload);
      if (set.size === 0) listeners.delete(projectId);
    };
  }, [projectId, reload]);

  useEffect(() => {
    if (resource.status !== "ready") return;
    linkedLibrariesStore(project).set({
      components: resource.data.flatMap((library) =>
        library.components.map((component) => ({ ...component, libraryId: library.libraryId })),
      ),
      tokens: resource.data.map(({ libraryId, name, tokens }) => ({ libraryId, name, tokens })),
    });
  }, [project, resource]);

  return null;
}
