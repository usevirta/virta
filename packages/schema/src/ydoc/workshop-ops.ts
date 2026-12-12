import { transact } from "./accessors";
import type { ProjectDocAccessor } from "./project-doc";
import type { BoardTimer, BoardVoting } from "../doc/board";
import type { NodeId, UserId } from "../doc/ids";

export type WorkshopBoard = NonNullable<ReturnType<ProjectDocAccessor["boards"]["at"]>>;

// Workshop controls must not be replayed by a participant's ordinary canvas undo.
const origin = "system";
export function startVoting(board: WorkshopBoard, ids: readonly NodeId[], limit: number) {
  if (board.object("voting")?.get("active") || !Number.isInteger(limit) || limit < 1 || limit > 12)
    return false;
  const nodes = board.record("nodes");
  const votes: BoardVoting["votes"] = {};
  // Install every shared map before the first vote so concurrent first dots merge.
  for (const id of ids) if (nodes?.has(id)) votes[id] = {};
  if (!Object.keys(votes).length) return false;
  board.set("voting", { active: true, votesPerUser: limit, votes }, origin);
  return true;
}

/** Two offline tabs of the same account can spend the last dot on different nodes.
 * Allocate a merged ballot in stable id order on every client, including at close. */
export function tallyVotes(session: BoardVoting) {
  const used = new Map<UserId, number>();
  const totals = new Map<NodeId, number>();
  const votes: BoardVoting["votes"] = {};
  let total = 0;
  for (const id of (Object.keys(session.votes) as NodeId[]).sort()) {
    const ballot: Record<UserId, number> = {};
    votes[id] = ballot;
    let count = 0;
    const raw = session.votes[id] ?? {};
    for (const user of Object.keys(raw) as UserId[]) {
      const spent = used.get(user) ?? 0;
      const dots = Math.min(raw[user] ?? 0, session.votesPerUser - spent);
      if (dots <= 0) continue;
      ballot[user] = dots;
      used.set(user, spent + dots);
      count += dots;
    }
    totals.set(id, count);
    total += count;
  }
  return { votes, used, totals, total };
}

export function changeVote(board: WorkshopBoard, user: UserId, id: NodeId, delta: 1 | -1) {
  const session = board.get("voting");
  if (!session?.active || !session.votes[id] || !board.record("nodes")?.has(id)) return false;
  const { used, votes } = tallyVotes(session);
  const mine = votes[id]?.[user] ?? 0;
  if (delta === 1 ? (used.get(user) ?? 0) >= session.votesPerUser : !mine) return false;
  const targets = board.object("voting")?.record("votes");
  if (!targets) return false;
  transact(board.y, origin, () => {
    // Clear any overflow from this account before spending or returning a dot.
    for (const target of targets.ids()) {
      const before = session.votes[target]?.[user] ?? 0;
      const next = (votes[target]?.[user] ?? 0) + (target === id ? delta : 0);
      if (next === before) continue;
      const counts = targets.at(target);
      if (next) counts?.set(user, next, origin);
      else counts?.delete(user, origin);
    }
  });
  return true;
}

export function endVoting(board: WorkshopBoard) {
  const session = board.get("voting");
  if (!session?.active) return;
  // Freeze a new shared map. Delayed writes to the old one cannot move the result.
  board.set("voting", { ...session, active: false, votes: tallyVotes(session).votes }, origin);
}

export function timeLeft(timer: BoardTimer, now: number) {
  return timer.endsAt === null ? timer.durationMs : Math.max(0, Date.parse(timer.endsAt) - now);
}

export function startTimer(board: WorkshopBoard, user: UserId, minutes: number, now: number) {
  const current = board.get("timer");
  if (
    (current && timeLeft(current, now) > 0) ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > 120
  )
    return;
  const durationMs = minutes * 60000;
  board.set(
    "timer",
    { startedBy: user, durationMs, endsAt: new Date(now + durationMs).toISOString() },
    origin,
  );
}
export function controlTimer(
  board: WorkshopBoard,
  action: "stop" | "pause" | "resume",
  now: number,
) {
  const timer = board.get("timer");
  if (!timer) return;
  if (action === "stop") {
    board.set("timer", undefined, origin);
    return;
  }
  const durationMs = timeLeft(timer, now);
  if (durationMs === 0) return;
  if (action === "pause" && timer.endsAt)
    board.set("timer", { ...timer, durationMs, endsAt: null }, origin);
  if (action === "resume" && !timer.endsAt)
    board.set("timer", { ...timer, endsAt: new Date(now + durationMs).toISOString() }, origin);
}
