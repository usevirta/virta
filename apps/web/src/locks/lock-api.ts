import { LockGrant, LockHolder } from "@virta/schema/locks";
import { z } from "zod";
import type { ApiClient } from "../app/api-client";

/** The lock REST API of one project (M1-10), by lockable object (`docs.id` of a page source). */
export type LockApi = {
  /** Takes or renews the lock; rejects with `locked` (423) when someone else holds it. */
  acquire: (objectId: string) => Promise<LockGrant>;
  /** Renews the TTL; rejects with `conflict` (409) when the token is stale or the lock is gone. */
  heartbeat: (objectId: string, token: string) => Promise<void>;
  release: (objectId: string, token: string) => Promise<void>;
  /**
   * Release that survives the page going away (tab closed, navigation). Fire and forget: when it
   * does not arrive the lock simply expires after its TTL.
   */
  releaseOnUnload: (objectId: string, token: string) => void;
  /** Current holder, without any token; null when free. */
  holder: (objectId: string) => Promise<LockHolder | null>;
  /** Holders of every locked page of the project in one read; free pages are absent. */
  list: () => Promise<{ objectId: string; holder: LockHolder }[]>;
};

const Released = z.object({ released: z.boolean() });
const ListResponse = z.object({
  locks: z.array(z.object({ objectId: z.string(), holder: LockHolder })),
});
const HolderResponse = z.object({ holder: LockHolder.nullable() });

export function createLockApi(
  api: ApiClient,
  projectId: string,
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
): LockApi {
  return createScopedLockApi(api, `/projects/${encodeURIComponent(projectId)}`, fetchImpl);
}

/** The same lock API on the component sources of a workspace library draft (M5-10). */
export function createLibraryLockApi(
  api: ApiClient,
  libraryId: string,
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
): LockApi {
  return createScopedLockApi(api, `/libraries/${encodeURIComponent(libraryId)}`, fetchImpl);
}

function createScopedLockApi(api: ApiClient, scope: string, fetchImpl: typeof fetch): LockApi {
  const path = (objectId: string) => `${scope}/locks/${encodeURIComponent(objectId)}`;
  return {
    acquire: (objectId) => api.json("POST", path(objectId), LockGrant),
    heartbeat: async (objectId, token) => {
      await api.json("POST", `${path(objectId)}/heartbeat`, LockHolder, { token });
    },
    release: async (objectId, token) => {
      await api.json("DELETE", path(objectId), Released, { token });
    },
    releaseOnUnload: (objectId, token) => {
      // `keepalive` lets the request outlive the document; sendBeacon cannot send DELETE.
      fetchImpl(api.url(path(objectId)), {
        method: "DELETE",
        keepalive: true,
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      }).catch(() => undefined);
    },
    list: async () => (await api.json("GET", `${scope}/locks`, ListResponse)).locks,
    holder: async (objectId) => (await api.json("GET", path(objectId), HolderResponse)).holder,
  };
}
