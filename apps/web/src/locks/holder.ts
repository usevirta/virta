import { z } from "zod";
import type { AvatarColor } from "../ui";
import type { LockHolder } from "@virta/schema/locks";

/** Who holds a page lock, as the UI shows it. */
export type LockHolderInfo = {
  name: string;
  /** ISO timestamp of the acquisition. */
  since: string;
  /** External agent (MCP): hexagon avatar and agent color. */
  agent: boolean;
  /** Unknown when the holder only comes from a `locked` error. */
  actorId: string | null;
  /** The signed-in user (another tab of theirs, or this one). */
  mine: boolean;
};

export function holderInfo(holder: LockHolder, selfId: string | null): LockHolderInfo {
  return {
    name: holder.actorName,
    since: holder.since,
    agent: holder.actorKind === "agent",
    actorId: holder.actorId,
    mine: holder.actorKind === "user" && selfId !== null && holder.actorId === selfId,
  };
}

/** Details of a 423 `locked` error: the holder's name and since (10 · Multiplayer). */
const LockedDetails = z.object({ holder: z.string().min(1), since: z.iso.datetime() });

/** The holder named by a `locked` error; a 423 always means another actor holds the lock. */
export function holderFromLocked(details: unknown): LockHolderInfo | null {
  const parsed = LockedDetails.safeParse(details);
  if (!parsed.success) return null;
  return {
    name: parsed.data.holder,
    since: parsed.data.since,
    agent: false,
    actorId: null,
    mine: false,
  };
}

export function sameHolder(a: LockHolderInfo | null, b: LockHolderInfo | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.name === b.name &&
    a.since === b.since &&
    a.agent === b.agent &&
    a.actorId === b.actorId &&
    a.mine === b.mine
  );
}

const COLORS: readonly AvatarColor[] = ["c1", "c2", "c3"];

/** A stable collaborator color per person, the same in every client. */
export function holderColor(holder: LockHolderInfo): AvatarColor {
  // By name: a `locked` error names the holder before its id is known.
  return nameColor(holder.name);
}

/** The collaborator color of a person known only by name (lock holders, notifications). */
export function nameColor(key: string): AvatarColor {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return COLORS[hash % COLORS.length] ?? "c1";
}
