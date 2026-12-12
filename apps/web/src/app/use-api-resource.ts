import { useCallback, useEffect, useState } from "react";
import { remember, recall } from "../collab/offline-session";
import { ApiError, isApiError } from "./api-client";
import { useApi } from "./api-context";
import type { z } from "zod";

export type Resource<T> =
  { status: "loading" } | { status: "ready"; data: T } | { status: "error"; error: ApiError };

type Settled<T> = { key: string; result: Exclude<Resource<T>, { status: "loading" }> };

/**
 * Loads a JSON resource with GET and validates it against `schema`. A `null` path loads nothing.
 * `reload` fetches again; `setData` swaps in a value the caller already knows is current.
 * Define the schema at module level so the request is not repeated on every render.
 */
export function useApiResource<T>(
  path: string | null,
  schema: z.ZodType<T>,
  offlineUser?: string,
): { resource: Resource<T>; reload: () => void; setData: (update: (current: T) => T) => void } {
  const api = useApi();
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<Settled<T> | null>(null);

  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    const key = offlineUser && offlineUser + path;
    api.json("GET", path, schema).then(
      (data) => {
        if (!cancelled && key) remember(key, data);
        if (!cancelled) setSettled({ key: path, result: { status: "ready", data } });
      },
      (error: unknown) => {
        if (cancelled) return;
        const failure = isApiError(error)
          ? error
          : new ApiError("internal", 0, "Unexpected failure");
        if (key && failure.code !== "network") remember(key, undefined);
        const cached = key && failure.code === "network" ? recall(key, schema) : undefined;
        setSettled({
          key: path,
          result:
            cached === undefined
              ? { status: "error", error: failure }
              : { status: "ready", data: cached },
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, path, schema, attempt, offlineUser]);

  const reload = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  const setData = useCallback((update: (current: T) => T) => {
    setSettled((current) =>
      current?.result.status === "ready"
        ? { ...current, result: { status: "ready", data: update(current.result.data) } }
        : current,
    );
  }, []);

  /** The last result stays on screen while a reload runs; another path starts from loading. */
  const resource: Resource<T> =
    settled && settled.key === path ? settled.result : { status: "loading" };
  return { resource, reload, setData };
}
