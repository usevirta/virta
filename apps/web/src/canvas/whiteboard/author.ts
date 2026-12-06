import { useContext, useSyncExternalStore } from "react";
import { TextLockContext } from "../text-editing/cooperative-lock";
import type { PresenceActor } from "@virta/schema";

const NO_SUBSCRIPTION = () => () => undefined;

/**
 * A node's author when they are known here: this client's own user or a collaborator present on
 * the project. Null otherwise (only the id is stored in the node).
 */
export function useAuthor(userId: string | undefined): PresenceActor | null {
  const scope = useContext(TextLockContext);
  return useSyncExternalStore(scope?.peers.subscribe ?? NO_SUBSCRIPTION, () => {
    if (userId === undefined || !scope) return null;
    const self = scope.publisher?.getState().actor;
    if (self?.id === userId) return self;
    return scope.peers.getSnapshot().find((entry) => entry.actor.id === userId)?.actor ?? null;
  });
}

/** The user id new nodes record as their author: this client's actor, when it is a person. */
export function useSelfUserId(): string | null {
  const scope = useContext(TextLockContext);
  const self = scope?.publisher?.getState().actor;
  return self?.kind === "user" ? self.id : null;
}
