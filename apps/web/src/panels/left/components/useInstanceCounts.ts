import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../../app/api-context";
import { componentsApi } from "../../../features/components/components-api";

/** After an insert, how long to wait before counting again (the edit reaches the server first). */
export const RECOUNT_DELAY_MS = 800;

/**
 * Instances of every component of the project for the components panel, from one batch request
 * (`GET /projects/:id/components/instance-counts`); null while unknown or when it failed. Counted
 * again when `key` changes (components added, deleted or renamed) and on `recount`, which the
 * panel calls after an insert. The last counts stay shown while a new count is under way.
 */
export function useInstanceCounts(
  projectId: string | null,
  key: string,
): { counts: Readonly<Record<string, number>> | null; recount: () => void } {
  const api = useApi();
  const [counts, setCounts] = useState<Readonly<Record<string, number>> | null>(null);
  const [version, setVersion] = useState(0);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    if (projectId === null) return;
    let live = true;
    componentsApi(api)
      .instanceCounts(projectId)
      .then(
        (next) => {
          if (live) setCounts(next);
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [api, projectId, key, version]);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const recount = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setVersion((current) => current + 1);
    }, RECOUNT_DELAY_MS);
  }, []);
  return { counts, recount };
}
