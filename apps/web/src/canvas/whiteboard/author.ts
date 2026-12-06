import { useContext, useSyncExternalStore } from "react";
import { actorLabel } from "../../collab/ui/peer-style";
import { TextLockContext } from "../text-editing/cooperative-lock";

const NO_SUBSCRIPTION = () => () => undefined;

/**
 * The short display name of a node's author when they are known here: this client's own user or
 * a collaborator present on the project. Null otherwise (the name is not stored in the node).
 */
export function useAuthorName(userId: string | undefined): string | null {
  const scope = useContext(TextLockContext);
  return useSyncExternalStore(scope?.peers.subscribe ?? NO_SUBSCRIPTION, () => {
    if (userId === undefined || !scope) return null;
    const self = scope.publisher?.getState().actor;
    if (self?.id === userId) return actorLabel(self);
    const peer = scope.peers.getSnapshot().find((entry) => entry.actor.id === userId);
    return peer ? actorLabel(peer.actor) : null;
  });
}

/** The user id new nodes record as their author: this client's actor, when it is a person. */
export function useSelfUserId(): string | null {
  const scope = useContext(TextLockContext);
  const self = scope?.publisher?.getState().actor;
  return self?.kind === "user" ? self.id : null;
}
