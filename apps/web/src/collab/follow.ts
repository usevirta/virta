import { useMemo, useSyncExternalStore } from "react";
import { fitCamera, MAX_ZOOM, type CameraStore } from "../canvas/camera";
import {
  actorKey,
  createPeerStore,
  groupPeers,
  type PeerPresence,
  type PeerStore,
  type PresencePublisher,
} from "./presence";
import type { Camera, Rect, Size } from "../canvas/coords";
import type { BoardId, PresenceActor } from "@virta/schema";
import type { Awareness } from "y-protocols/awareness";

/**
 * Follow and spotlight (10 · Multiplayer): this client's camera and board mirror another actor's
 * viewport until the user moves the camera. An actor in spotlight asks everyone to follow them;
 * each client can stop, and is not pulled back until that spotlight ends and starts again.
 */

/** Why this client follows someone: it chose to (avatar) or they asked everyone (spotlight). */
export type FollowReason = "avatar" | "spotlight";

export type Following = { clientId: number; reason: FollowReason; actor: PresenceActor };

export type FollowState = {
  following: Following | null;
  /** This client asks everyone to follow it. */
  spotlighting: boolean;
};

/** The camera that shows the whole followed viewport, centered in a canvas of `size`. */
export function followCamera(viewport: Rect, size: Size): Camera {
  return fitCamera(viewport, size, { padding: 0, maxZoom: MAX_ZOOM });
}

export type FollowController = {
  getSnapshot: () => FollowState;
  subscribe: (listener: () => void) => () => void;
  /** Follows another client until the user moves the camera or calls `stop`. */
  follow: (clientId: number) => void;
  stop: () => void;
  /** Starts or ends this client's spotlight; starting it stops following anyone. */
  spotlight: (on: boolean) => void;
};

type Options = {
  camera: CameraStore;
  peers: PeerStore;
  /** This client's presence; without one it can follow but not spotlight. */
  publisher: PresencePublisher | null;
  /** Shows another board: the followed actor moved there. */
  onBoard: (boardId: BoardId) => void;
};

const sameRect = (a: Rect | null, b: Rect | null) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);

const sameActor = (a: PresenceActor, b: PresenceActor) =>
  a.id === b.id && a.kind === b.kind && a.name === b.name && a.color === b.color;

const IDLE: FollowState = { following: null, spotlighting: false };

/**
 * Follows other clients on `peers`. It works while it has a subscriber; the last unsubscribe
 * stops following and ends this client's spotlight.
 */
export function createFollowController({
  camera,
  peers,
  publisher,
  onBoard,
}: Options): FollowController {
  let target: { key: string; reason: FollowReason } | null = null;
  /** A spotlight this client left: not followed again until it ends. */
  let dismissed: string | null = null;
  /** The camera this controller set last; any other camera means the user moved. */
  let applied: Camera | null = null;
  let applying = false;
  let shownViewport: Rect | null = null;
  let shownBoard: BoardId | null = null;
  let snapshot: FollowState = IDLE;
  const listeners = new Set<() => void>();

  const spotlighting = () => publisher?.getState().spotlight ?? false;

  const publish = (following: Following | null) => {
    const prev = snapshot.following;
    const same =
      prev === following ||
      (!!prev &&
        !!following &&
        prev.clientId === following.clientId &&
        prev.reason === following.reason &&
        sameActor(prev.actor, following.actor));
    if (same && snapshot.spotlighting === spotlighting()) return;
    snapshot = { following: same ? prev : following, spotlighting: spotlighting() };
    for (const listener of [...listeners]) listener();
  };

  const applyViewport = (viewport: Rect) => {
    applying = true;
    camera.setCamera(followCamera(viewport, camera.getViewport()));
    applied = camera.getSnapshot();
    applying = false;
    shownViewport = viewport;
  };

  const clearTarget = () => {
    target = null;
    applied = null;
    shownViewport = null;
    shownBoard = null;
  };

  const sync = () => {
    const all = groupPeers(peers.getSnapshot(), publisher?.getState().actor);
    const byKey = (key: string) => all.find(({ peer }) => actorKey(peer.actor) === key)?.peer;
    if (dismissed !== null && !byKey(dismissed)?.spotlight) dismissed = null;
    let peer = target && byKey(target.key);
    if (target && (!peer || (target.reason === "spotlight" && !peer.spotlight))) {
      clearTarget();
    }
    if (!target && !spotlighting()) {
      peer = all.find(({ peer }) => peer.spotlight && actorKey(peer.actor) !== dismissed)?.peer;
      if (peer) target = { key: actorKey(peer.actor), reason: "spotlight" };
    }
    if (!target || !peer) {
      publish(null);
      return;
    }
    if (peer.boardId !== null && peer.boardId !== shownBoard) {
      shownBoard = peer.boardId;
      onBoard(peer.boardId);
    }
    if (peer.viewport && !sameRect(peer.viewport, shownViewport)) applyViewport(peer.viewport);
    publish({ clientId: peer.clientId, reason: target.reason, actor: peer.actor });
  };

  const stop = () => {
    if (!target) return;
    if (target.reason === "spotlight") dismissed = target.key;
    clearTarget();
    publish(null);
  };

  const onCamera = () => {
    if (applying || !target || applied === null) return;
    // A new canvas size keeps the snapshot: fit the followed viewport again.
    if (camera.getSnapshot() === applied) {
      if (shownViewport) applyViewport(shownViewport);
      return;
    }
    stop();
  };

  // Peers and camera are watched while someone listens, like the stores of useSyncExternalStore.
  let detach: (() => void) | null = null;
  const attach = () => {
    const offPeers = peers.subscribe(sync);
    const offCamera = camera.subscribe(onCamera);
    sync();
    detach = () => {
      offPeers();
      offCamera();
      clearTarget();
      if (spotlighting()) publisher?.update({ spotlight: false });
      snapshot = IDLE;
    };
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (!detach) attach();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          detach?.();
          detach = null;
        }
      };
    },
    follow(clientId) {
      clearTarget();
      const peer = peers.getSnapshot().find((entry) => entry.clientId === clientId);
      if (peer) target = { key: actorKey(peer.actor), reason: "avatar" };
      sync();
    },
    stop,
    spotlight(on) {
      if (!publisher) return;
      publisher.update({ spotlight: on });
      if (on) clearTarget();
      sync();
    },
  };
}

const NO_CONTROLLER = {
  getSnapshot: () => IDLE,
  subscribe: () => () => undefined,
};

export type FollowApi = FollowState & {
  follow: (peer: PeerPresence) => void;
  stop: () => void;
  spotlight: (on: boolean) => void;
};

/**
 * Follow and spotlight for the editor: one controller per awareness, camera and publisher.
 * `onBoard` shows another board and must be referentially stable (a state setter).
 */
export function useFollow(
  awareness: Awareness | null,
  camera: CameraStore,
  publisher: PresencePublisher | null,
  onBoard: (boardId: BoardId) => void,
): FollowApi {
  const controller = useMemo(
    () =>
      awareness
        ? createFollowController({
            camera,
            peers: createPeerStore(awareness),
            publisher,
            onBoard,
          })
        : null,
    [awareness, camera, publisher, onBoard],
  );
  const store = controller ?? NO_CONTROLLER;
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return useMemo(
    () => ({
      ...state,
      follow: (peer) => {
        controller?.follow(peer.clientId);
      },
      stop: () => {
        controller?.stop();
      },
      spotlight: (on) => {
        controller?.spotlight(on);
      },
    }),
    [state, controller],
  );
}
