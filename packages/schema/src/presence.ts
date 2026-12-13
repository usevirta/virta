import { z } from "zod";
import { BoardId, ComponentId, NodeId, PageId, Vid } from "./doc/ids";

/**
 * Multiplayer presence (10 · Multiplayer): what each client shares through the awareness of the
 * project root document, under one field. It is never stored. States come from other clients, so
 * they are validated on read and a malformed one is ignored. Agents (MCP) publish the same state.
 */

/** The awareness field holding a client's presence. */
export const PRESENCE_FIELD = "presence";

/** About 20 updates per second at most (cursor moves); later changes are merged into the next. */
export const PRESENCE_INTERVAL_MS = 50;

/** Selected node ids shared at most; a larger selection is truncated. */
export const MAX_PRESENCE_NODES = 1000;

export const PresenceActorKind = z.enum(["user", "agent"]);
export type PresenceActorKind = z.infer<typeof PresenceActorKind>;

/** Collaborator color tokens (16 · Color): `--c1`..`--c3` for people, `--agent` for agents. */
export const PresenceColor = z.enum(["c1", "c2", "c3", "agent"]);
export type PresenceColor = z.infer<typeof PresenceColor>;

const PEOPLE_COLORS = ["c1", "c2", "c3"] as const;

/** The color of an actor: always `agent` for agents, a stable person color from the id otherwise. */
export function presenceColor(kind: PresenceActorKind, id: string): PresenceColor {
  if (kind === "agent") return "agent";
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return PEOPLE_COLORS[hash % PEOPLE_COLORS.length] ?? "c1";
}

export const PresenceActor = z
  .object({
    /** User id, or the agent session id. */
    id: z.string().min(1).max(200),
    /** Project-local identity shared by an agent's sessions. Older agents only send id. */
    agentId: z.string().min(1).max(200).optional(),
    kind: PresenceActorKind,
    /** Display name; agents carry their full label ("Desk Agent · Maya"). */
    name: z.string().trim().min(1).max(120),
    /** Avatar asset id; null shows the initials. */
    avatar: z.string().min(1).max(200).nullable(),
    color: PresenceColor,
  })
  .refine((actor) => (actor.kind === "agent") === (actor.color === "agent"), {
    message: "Agents, and only agents, use the agent color",
  });
export type PresenceActor = z.infer<typeof PresenceActor>;

/** The profile name as entered, falling back to the email's local part. */
export function presenceName(name: string, email: string): string {
  return (name.trim() || email.split("@")[0] || "?").slice(0, 120);
}

const Point = z.object({ x: z.number(), y: z.number() });

/** A rectangle in board units. */
const Rect = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
});

export const PresenceSelection = z
  .object({
    nodeIds: z.array(NodeId).max(MAX_PRESENCE_NODES),
    /** An element inside the only selected node (a frame in edit mode). */
    vid: Vid.nullable(),
  })
  .refine((selection) => selection.vid === null || selection.nodeIds.length === 1, {
    message: "An element is selected inside exactly one frame",
  });
export type PresenceSelection = z.infer<typeof PresenceSelection>;

/** What the actor is editing: a page or a component (source lock), or a board node's text. */
export const PresenceEditing = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("page"), id: PageId }),
  z.object({ kind: z.literal("component"), id: ComponentId }),
  z.object({ kind: z.literal("node"), id: NodeId }),
]);
export type PresenceEditing = z.infer<typeof PresenceEditing>;

export const PresenceState = z.object({
  actor: PresenceActor,
  /** The board on screen; null outside a board. */
  boardId: BoardId.nullable(),
  /** Pointer position in board coordinates; null when the pointer is off the canvas. */
  cursor: Point.nullable(),
  selection: PresenceSelection,
  /** Visible part of the board, in board coordinates. */
  viewport: Rect.nullable(),
  editing: PresenceEditing.nullable(),
  /** The actor asks everyone to follow them. */
  spotlight: z.boolean(),
});
export type PresenceState = z.infer<typeof PresenceState>;

/** A valid presence of another client. */
export type PeerPresence = PresenceState & { clientId: number };

/** The presences of the other clients, ordered by client id; malformed states are skipped. */
export function readPeers(
  states: ReadonlyMap<number, Record<string, unknown>>,
  selfClientId: number,
): PeerPresence[] {
  const peers: PeerPresence[] = [];
  for (const [clientId, state] of states) {
    if (clientId === selfClientId) continue;
    const parsed = PresenceState.safeParse(state[PRESENCE_FIELD]);
    if (parsed.success) peers.push({ ...parsed.data, clientId });
  }
  return peers.sort((a, b) => a.clientId - b.clientId);
}

// Browsers and Node both provide these timers; this package compiles without their type libraries.
declare function setTimeout(callback: () => void, ms: number): unknown;
declare function clearTimeout(handle: unknown): void;

/** The part of a y-protocols `Awareness` that publishing uses. */
export type PresenceAwareness = {
  setLocalStateField: (field: string, value: unknown) => void;
};

export type PresencePublisher = {
  getState: () => PresenceState;
  /** Changes the local presence; the awareness gets it at most once per interval. */
  update: (patch: Partial<Omit<PresenceState, "actor">>) => void;
  /** Removes the presence from the awareness; the publisher cannot be reused. */
  destroy: () => void;
};

/**
 * Publishes one client's presence. The first state goes out at once; after that changes are
 * throttled to one update per `intervalMs` (leading and trailing), so a moving cursor sends about
 * 20 updates per second and the last position always arrives.
 */
export function createPresencePublisher(
  awareness: PresenceAwareness,
  actor: PresenceActor,
  options: { intervalMs?: number } = {},
): PresencePublisher {
  const intervalMs = options.intervalMs ?? PRESENCE_INTERVAL_MS;
  let state: PresenceState = {
    actor,
    boardId: null,
    cursor: null,
    selection: { nodeIds: [], vid: null },
    viewport: null,
    editing: null,
    spotlight: false,
  };
  let last = -Infinity;
  let timer: unknown = null;
  let destroyed = false;

  const flush = () => {
    timer = null;
    last = Date.now();
    awareness.setLocalStateField(PRESENCE_FIELD, state);
  };

  flush();

  return {
    getState: () => state,
    update: (patch) => {
      if (destroyed) return;
      const selection = patch.selection;
      state = {
        ...state,
        ...patch,
        ...(selection && selection.nodeIds.length > MAX_PRESENCE_NODES
          ? { selection: { ...selection, nodeIds: selection.nodeIds.slice(0, MAX_PRESENCE_NODES) } }
          : {}),
      };
      if (timer !== null) return;
      const wait = last + intervalMs - Date.now();
      if (wait <= 0) flush();
      else timer = setTimeout(flush, wait);
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      awareness.setLocalStateField(PRESENCE_FIELD, null);
    },
  };
}
