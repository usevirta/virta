import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { actorLabel } from "../../collab/ui/peer-style";
import { useT } from "../../i18n/hooks";
import { useToast } from "../../ui";
import type { PeerPresence, PeerStore, PresencePublisher } from "../../collab/presence";
import type { NodeId } from "@virta/schema";

/**
 * Cooperative locks on the text of sticky, text and shape nodes (10 · Multiplayer): while this
 * client edits a node's text it publishes `editing: node` in its presence; other clients show who
 * is editing and do not open their text editor. Nothing is enforced on the server, and an edit
 * that slips through anyway merges through the CRDT.
 */

/** The other actor editing a node's text (the first by client id), or null. */
export function textLockHolder(
  peers: readonly PeerPresence[],
  nodeId: NodeId,
): PeerPresence | null {
  return peers.find((peer) => peer.editing?.kind === "node" && peer.editing.id === nodeId) ?? null;
}

export type TextEditStart = { ok: true; release: () => void } | { ok: false; holder: PeerPresence };

/**
 * Starts editing a node's text: refused while another actor holds it, otherwise published until
 * `release`. Without a publisher (offline) the edit still starts, unannounced.
 */
export function beginTextEdit(
  publisher: PresencePublisher | null,
  peers: readonly PeerPresence[],
  nodeId: NodeId,
): TextEditStart {
  const holder = textLockHolder(peers, nodeId);
  if (holder) return { ok: false, holder };
  publisher?.update({ editing: { kind: "node", id: nodeId } });
  return {
    ok: true,
    release: () => {
      const editing = publisher?.getState().editing;
      if (editing?.kind === "node" && editing.id === nodeId) publisher?.update({ editing: null });
    },
  };
}

/** The presences the text editors of the board read and publish to; provided by the editor. */
export type TextLockScope = { peers: PeerStore; publisher: PresencePublisher | null };

export const TextLockContext = createContext<TextLockScope | null>(null);

const NO_PEERS: PeerStore = { getSnapshot: () => [], subscribe: () => () => undefined };

export type TextLock = {
  /** Another actor editing this node's text; its renderer shows their color and name. */
  holder: PeerPresence | null;
  /**
   * Call before opening the text editor: false while someone else edits it (a hint names them),
   * true once this client announced its own edit.
   */
  begin: () => boolean;
  /** Call when the text editor closes. Unmounting ends the edit too. */
  end: () => void;
};

/** The holder of one node's lock as a store; the snapshot changes only with the holder. */
function holderStore(peers: PeerStore, nodeId: NodeId) {
  let last: PeerPresence | null = null;
  return {
    subscribe: peers.subscribe,
    getSnapshot: () => {
      const next = textLockHolder(peers.getSnapshot(), nodeId);
      const same =
        next === last ||
        (next !== null &&
          last !== null &&
          next.clientId === last.clientId &&
          next.actor.name === last.actor.name &&
          next.actor.color === last.actor.color);
      if (!same) last = next;
      return last;
    },
  };
}

/** What an edit session reads when an edit begins: the presences, and who to tell on refusal. */
type SessionContext = {
  scope: TextLockScope | null;
  onRefused: (holder: PeerPresence) => void;
};

/**
 * Begin and end of this client's edits of one node. The context is read when an edit begins and
 * can change in between (`use`), so a session lives as long as its node.
 */
function editSession(
  nodeId: NodeId,
): Pick<TextLock, "begin" | "end"> & { use: (context: SessionContext) => void } {
  let release: (() => void) | null = null;
  let context: SessionContext = { scope: null, onRefused: () => undefined };
  return {
    use: (next) => {
      context = next;
    },
    begin: () => {
      const { scope, onRefused } = context;
      const peers = scope?.peers.getSnapshot() ?? [];
      const start = beginTextEdit(scope?.publisher ?? null, peers, nodeId);
      if (!start.ok) {
        onRefused(start.holder);
        return false;
      }
      release?.();
      release = start.release;
      return true;
    },
    end: () => {
      release?.();
      release = null;
    },
  };
}

/** The cooperative lock of one text node, for its renderer (whiteboard nodes, M9). */
export function useTextLock(nodeId: NodeId): TextLock {
  const scope = useContext(TextLockContext);
  const peers = scope?.peers ?? NO_PEERS;
  const toast = useToast();
  const t = useT("common");

  // Re-renders only when the holder changes, not on every cursor move of the peers.
  const store = useMemo(() => holderStore(peers, nodeId), [peers, nodeId]);
  const holder = useSyncExternalStore(store.subscribe, store.getSnapshot);

  // The session depends on the node only: a language or presence change must not end an edit
  // (its editor would close and the lock be dropped); it gets the rest after each render.
  const session = useMemo(() => editSession(nodeId), [nodeId]);
  useEffect(() => {
    session.use({
      scope,
      onRefused: (other) => {
        toast({ message: t("textLock.hint", { name: actorLabel(other.actor) }), icon: "lock" });
      },
    });
  });
  useEffect(() => session.end, [session]);

  const { begin, end } = session;
  return useMemo(() => ({ holder, begin, end }), [holder, begin, end]);
}
