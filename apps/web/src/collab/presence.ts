import {
  createPresencePublisher,
  presenceColor,
  presenceName,
  readPeers,
  type NodeId,
  type PeerPresence as ClientPresence,
  type PresenceActor,
  type PresencePublisher,
  type PresenceSelection,
} from "@virta/schema";
import { useMemo, useSyncExternalStore } from "react";
import type { Awareness } from "y-protocols/awareness";

export type { PresenceActor, PresencePublisher, PresenceSelection };

/** Activity is observed locally. Awareness keepalives must never steal Follow. */
export type PeerPresence = ClientPresence & { activity?: number };

export function actorKey(actor: PresenceActor): string {
  if (actor.kind === "user") return `user:${actor.id}`;
  return actor.agentId ? `agent:${actor.agentId}` : `session:${actor.id}`;
}

type PeerGroup = { peer: PeerPresence; connections: number };

function preferPeer(next: PeerPresence, current: PeerPresence): boolean {
  if (next.spotlight !== current.spotlight) return next.spotlight;
  if (!!next.cursor !== !!current.cursor) return !!next.cursor;
  if (!next.cursor && !!next.viewport !== !!current.viewport) return !!next.viewport;
  return (next.activity ?? 0) > (current.activity ?? 0);
}

/** Keep row order stable while the active client changes. A presenter owns their spotlight. */
export function groupPeers(
  peers: readonly PeerPresence[],
  self?: PresenceActor | null,
): PeerGroup[] {
  const groups = new Map<string, PeerGroup>();
  const selfKey = self && actorKey(self);
  for (const peer of peers) {
    const key = actorKey(peer.actor);
    if (key === selfKey) continue;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { peer, connections: 1 });
      continue;
    }
    group.connections++;
    if (preferPeer(peer, group.peer)) group.peer = peer;
  }
  return [...groups.values()];
}

/** The signed-in user as a presence actor; the color is the same in every client. */
export function userActor(user: {
  id: string;
  name: string;
  email: string;
  avatarAssetId: string | null;
}): PresenceActor {
  return {
    id: user.id,
    kind: "user",
    name: presenceName(user.name, user.email),
    avatar: user.avatarAssetId,
    color: presenceColor("user", user.id),
  };
}

export type PeerStore = {
  getSnapshot: () => readonly PeerPresence[];
  subscribe: (listener: () => void) => () => void;
};

const NO_PEERS: readonly PeerPresence[] = [];

/**
 * The valid presences of the other clients on an awareness, read again on every change. The
 * snapshot keeps its identity until the states change, so it fits `useSyncExternalStore`.
 */
export function createPeerStore(awareness: Awareness): PeerStore {
  let peers: readonly PeerPresence[] | null = null;
  let activity = 0;
  const read = () => {
    const previous = new Map(peers?.map((peer) => [peer.clientId, peer]));
    const next = readPeers(awareness.getStates(), awareness.clientID);
    if (!next.length) return NO_PEERS;
    // Seed existing connections by receive time, then track moves on "change" only.
    activity = Math.max(activity + 1, Date.now());
    return next.map((peer) => {
      const old = previous.get(peer.clientId);
      const moved =
        !old ||
        old.boardId !== peer.boardId ||
        old.cursor?.x !== peer.cursor?.x ||
        old.cursor?.y !== peer.cursor?.y ||
        (!peer.cursor &&
          (old.viewport?.x !== peer.viewport?.x ||
            old.viewport?.y !== peer.viewport?.y ||
            old.viewport?.w !== peer.viewport?.w ||
            old.viewport?.h !== peer.viewport?.h));
      const received = awareness.meta.get(peer.clientId)?.lastUpdated ?? 0;
      return { ...peer, activity: peers === null ? received : moved ? activity : old.activity };
    });
  };
  return {
    getSnapshot: () => (peers ??= read()),
    subscribe: (listener) => {
      // States may have changed while nobody listened.
      peers = null;
      const onChange = () => {
        peers = read();
        listener();
      };
      awareness.on("change", onChange);
      return () => {
        awareness.off("change", onChange);
      };
    },
  };
}

const NO_STORE: PeerStore = { getSnapshot: () => NO_PEERS, subscribe: () => () => undefined };

/** The other actors on the awareness; empty without one. */
export function usePresencePeers(awareness: Awareness | null): readonly PeerPresence[] {
  const store = useMemo(() => (awareness ? createPeerStore(awareness) : NO_STORE), [awareness]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

type LocalPresenceStore = {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => PresencePublisher | null;
};

const NO_LOCAL: LocalPresenceStore = { subscribe: () => () => undefined, getSnapshot: () => null };

/** A publisher that exists exactly while the store has a subscriber, like the project connection. */
function createLocalPresenceStore(awareness: Awareness, actor: PresenceActor): LocalPresenceStore {
  let publisher: PresencePublisher | null = null;
  return {
    subscribe: (onChange) => {
      publisher = createPresencePublisher(awareness, actor);
      onChange();
      return () => {
        publisher?.destroy();
        publisher = null;
      };
    },
    getSnapshot: () => publisher,
  };
}

/**
 * Publishes this client's presence on the awareness while mounted; null until both exist. The
 * presence leaves the awareness on unmount, so peers drop this client at once. `actor` must be
 * referentially stable.
 */
export function useLocalPresence(
  awareness: Awareness | null,
  actor: PresenceActor | null,
): PresencePublisher | null {
  const store = useMemo(
    () => (awareness && actor ? createLocalPresenceStore(awareness, actor) : NO_LOCAL),
    [awareness, actor],
  );
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/** Where the local selection comes from: board nodes, plus an element in frame edit mode. */
export type PresenceSelectionSource = {
  getSnapshot: () => PresenceSelection;
  subscribe: (listener: () => void) => () => void;
};

/**
 * The board selection store as a presence selection source. The element selection of frame edit
 * mode plugs in here: a source that also reports the selected element's `vid`.
 */
export function nodeSelectionSource(store: {
  getSnapshot: () => readonly NodeId[];
  subscribe: (listener: () => void) => () => void;
}): PresenceSelectionSource {
  let ids: readonly NodeId[] | null = null;
  let selection: PresenceSelection = { nodeIds: [], vid: null };
  return {
    getSnapshot: () => {
      const next = store.getSnapshot();
      if (next !== ids) {
        ids = next;
        selection = { nodeIds: [...next], vid: null };
      }
      return selection;
    },
    subscribe: store.subscribe,
  };
}
