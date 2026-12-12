import { Inject, Injectable } from "@nestjs/common";
import {
  can,
  changeVote,
  controlTimer,
  CURRENT_SCHEMA_VERSION,
  endVoting,
  projectDoc,
  startTimer,
  startVoting,
  tallyVotes,
  UserId,
  VOTING_LIMIT,
  votingCandidates,
  votingChoices,
  type WorkshopBoard,
  type workshopTimer,
  type workshopVote,
} from "@virta/schema";
import {
  applyStoredDoc,
  docUpdates,
  loadDocState,
  lockDocUpdates,
  MAX_SOURCE_DOC_BYTES,
  storedBytes,
  type Db,
} from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { sql } from "drizzle-orm";
import * as Y from "yjs";
import { agentActor } from "../auth/agent-actor";
import { DocFlushService } from "../collab/doc-flush.service";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import type { z } from "zod";

type Action =
  | ({ kind: "vote" } & z.infer<typeof workshopVote>)
  | ({ kind: "timer" } & z.infer<typeof workshopTimer>);

export function applyWorkshop(board: WorkshopBoard, user: UserId, input: Action, now: number) {
  if (input.kind === "timer") {
    const changed =
      input.action === "start" && input.seconds !== undefined
        ? startTimer(board, user, input.seconds / 60, now)
        : controlTimer(board, input.action === "start" ? "resume" : input.action, now);
    if (!changed) throw new ConflictError("Invalid timer transition");
    return { timer: board.get("timer") ?? null };
  }
  if (input.sectionId && board.record("nodes")?.at(input.sectionId)?.get("type") !== "section")
    throw new NotFoundError("Section not found");
  if (input.action === "start") {
    const selected = input.selectedIds ?? [];
    const candidates = votingCandidates(
      votingChoices(board),
      input.sectionId ? [...selected, input.sectionId] : selected,
    );
    if (
      !startVoting(
        board,
        candidates.map(({ id }) => id),
        input.votesPerUser ?? VOTING_LIMIT.default,
      )
    )
      throw new ConflictError("Voting already active or no eligible targets");
  } else {
    if (!board.object("voting")?.get("active")) throw new ConflictError("No active vote on board");
    if (input.action === "end") endVoting(board);
    else if (!input.nodeId || !changeVote(board, user, input.nodeId, input.delta ?? 1))
      throw new ConflictError("Invalid target or vote limit reached");
  }
  const session = board.get("voting");
  if (!session) throw new ConflictError("Voting unavailable");
  const tally = tallyVotes(session);
  const totals = session.active
    ? Object.fromEntries([...tally.totals.keys()].map((id) => [id, tally.votes[id]?.[user] ?? 0]))
    : Object.fromEntries(tally.totals);
  return {
    active: session.active,
    votesPerUser: session.votesPerUser,
    totals,
    total: session.active ? (tally.used.get(user) ?? 0) : tally.total,
  };
}

@Injectable()
export class WorkshopService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(DocFlushService) private readonly flush: DocFlushService,
  ) {}

  async run(id: string, auth: unknown, input: Action) {
    const { userId, projectId } = await agentActor(this.db, id, auth, "write");
    const { rootDocId } = await this.projects.resolve(this.db, projectId, userId);
    await this.flush.flush(rootDocId);
    return this.db.transaction(async (tx) => {
      const { role, project } = await this.projects.resolve(tx, projectId, userId, true);
      if (project.archivedAt || !can(role, "editProject")) throw new ForbiddenError();
      await lockDocUpdates(tx, rootDocId);
      await agentActor(tx, id, auth, "write");
      if ((await storedBytes(tx, rootDocId)) > MAX_SOURCE_DOC_BYTES)
        throw new ConflictError("Project document exceeds the source size limit");
      const stored = await loadDocState(tx, rootDocId);
      if (!stored || stored.schemaVersion !== CURRENT_SCHEMA_VERSION)
        throw new ConflictError("Project document unavailable");
      const doc = new Y.Doc();
      try {
        applyStoredDoc(doc, stored);
        const board = projectDoc(doc).boards.at(input.boardId);
        if (!board) throw new NotFoundError("Board not found");
        const vector = Y.encodeStateVector(doc);
        const result = applyWorkshop(board, UserId.parse(userId), input, Date.now());
        await tx.insert(docUpdates).values({
          docId: rootDocId,
          actorKind: "agent",
          actorId: id,
          update: Buffer.from(Y.encodeStateAsUpdate(doc, vector)),
        });
        // Reuse the live holder's committed document refresh channel.
        await tx.execute(sql`select pg_notify('virta_library_copy', ${rootDocId})`);
        return result;
      } finally {
        doc.destroy();
      }
    });
  }
}
