import { useEffect } from "react";
import { useInvalidateAssetAliases } from "./useAssetResolver";
import type { ProjectClientEvent } from "../../collab/provider";

/** Where project events come from: the project's collab connection. */
export type ProjectEventSource = (listener: (event: ProjectClientEvent) => void) => () => void;

/**
 * Handles one project event for the asset resolver: an alias that was created, repointed,
 * renamed or deleted is asked again by the frames using it; after a reconnection, when alias
 * events may have been missed, every alias is.
 */
export function handleAssetAliasEvent(
  event: ProjectClientEvent,
  invalidate: (aliases?: readonly string[]) => void,
): void {
  if (event.type === "asset_aliases") invalidate(event.aliases);
  else invalidate();
}

/** Keeps the frames' aliases in step with the project's alias changes while mounted. */
export function useAssetAliasEvents(source: ProjectEventSource | null): void {
  const invalidate = useInvalidateAssetAliases();
  useEffect(() => {
    if (source === null) return;
    return source((event) => {
      handleAssetAliasEvent(event, invalidate);
    });
  }, [source, invalidate]);
}

/** Renders nothing; runs `useAssetAliasEvents` inside the asset URL store's context. */
export function AssetAliasEvents({ source }: { source: ProjectEventSource | null }): null {
  useAssetAliasEvents(source);
  return null;
}
