import {
  PRESENCE_FIELD,
  presenceColor,
  type PresenceActor,
  type PresenceActorKind,
  type PresenceState,
} from "@virta/schema";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";

export function actor(id: string, name: string, kind: PresenceActorKind = "user"): PresenceActor {
  return { id, kind, name, avatar: null, color: presenceColor(kind, id) };
}

/** A presence on `boardId` with nothing selected and no cursor, changed by `patch`. */
export function presenceOn(
  who: PresenceActor,
  boardId: string,
  patch: Partial<Omit<PresenceState, "actor" | "boardId">> = {},
): PresenceState {
  return {
    actor: who,
    boardId: boardId as PresenceState["boardId"],
    cursor: null,
    selection: { nodeIds: [], vid: null },
    viewport: null,
    editing: null,
    spotlight: false,
    ...patch,
  };
}

/**
 * Another client on `target`'s document: what it publishes reaches `target` the way the server
 * relays awareness updates.
 */
export function playPeer(target: Awareness) {
  const peer = new Awareness(new Y.Doc());
  peer.on("update", ({ added, updated, removed }: Record<string, number[]>) => {
    const changed = [...(added ?? []), ...(updated ?? []), ...(removed ?? [])];
    applyAwarenessUpdate(target, encodeAwarenessUpdate(peer, changed), "remote");
  });
  return {
    clientId: peer.clientID,
    /** Publishes a presence, valid or not. */
    set: (presence: unknown) => {
      peer.setLocalStateField(PRESENCE_FIELD, presence);
    },
    leave: () => {
      peer.destroy();
    },
  };
}
