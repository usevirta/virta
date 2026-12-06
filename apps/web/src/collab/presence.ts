import {
  createPresencePublisher,
  presenceColor,
  readPeers,
  type NodeId,
  type PeerPresence,
  type PresenceActor,
  type PresencePublisher,
  type PresenceSelection,
} from "@virta/schema";
import { useMemo, useSyncExternalStore } from "react";
import type { Awareness } from "y-protocols/awareness";

export type { PeerPresence, PresenceActor, PresencePublisher, PresenceSelection };

/** The signed-in user as a presence actor; the color is the same in every client. */
export function userActor(user: {
  id: string;
  name: string;
  email: string;
  avatarAssetId: string | null;
}): PresenceActor {
  // Peers only ever see a display name: an empty name falls back to the email's local part.
  const name = user.name.trim() || user.email.split("@")[0] || "?";
  return {
    id: user.id,
    kind: "user",
    name: name.slice(0, 120),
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
  const read = () => {
    const next = readPeers(awareness.getStates(), awareness.clientID);
    return next.length === 0 ? NO_PEERS : next;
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
