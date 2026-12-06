import { LockHolder } from "@virta/schema/locks";
import { z } from "zod";
import type { ApiClient } from "../app/api-client";

/** "Request control" and admin force release of page locks (10 · Multiplayer, M8-05). */
export type LockRequestApi = {
  /** Asks the holder for control; they get a notification. */
  request: (objectId: string, input: { message?: string; pageName?: string }) => Promise<void>;
  /** Withdraws this user's pending request. */
  cancel: (objectId: string) => Promise<void>;
  /** The holder hands the lock to `requesterId`, or keeps it. */
  answer: (objectId: string, requesterId: string, answer: "accept" | "decline") => Promise<void>;
  /** Admins only: takes the lock away from whoever holds it (audit-logged by the server). */
  forceRelease: (objectId: string) => Promise<void>;
};

const HolderResponse = z.object({ holder: LockHolder });
const Cancelled = z.object({ cancelled: z.boolean() });
const Declined = z.object({ declined: z.literal(true) });
const ForceReleased = z.object({ released: z.boolean() });

export function createLockRequestApi(api: ApiClient, projectId: string): LockRequestApi {
  const path = (objectId: string) =>
    `/projects/${encodeURIComponent(projectId)}/locks/${encodeURIComponent(objectId)}`;
  return {
    request: async (objectId, input) => {
      await api.json("POST", `${path(objectId)}/requests`, HolderResponse, input);
    },
    cancel: async (objectId) => {
      await api.json("DELETE", `${path(objectId)}/requests`, Cancelled);
    },
    answer: async (objectId, requesterId, answer) => {
      const url = `${path(objectId)}/requests/${encodeURIComponent(requesterId)}/${answer}`;
      if (answer === "accept") await api.json("POST", url, HolderResponse);
      else await api.json("POST", url, Declined);
    },
    forceRelease: async (objectId) => {
      await api.json("POST", `${path(objectId)}/force-release`, ForceReleased);
    },
  };
}
