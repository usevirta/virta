import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";

import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { CreateLink, can, projectDoc } from "@virta/schema";
import {
  applyStoredDoc,
  loadDocState,
  projects,
  shareLinks,
  shareKey,
  shareTtl,
  users,
  comments,
  commentThreads,
  commentReactions,
  type Db,
} from "@virta/schema/db";
import {
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from "@virta/schema/errors";
import {
  generateToken,
  hashToken,
  sessionKey,
  readCookie,
  sessionCookieName,
} from "@virta/schema/session";
import { and, desc, eq, isNull, inArray, sql, notExists, or } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import { AccessEventsService } from "../access/access-events.service";
import { AuditService } from "../audit/audit.service";
import { sessionCookieOptions } from "../auth/cookies";
import { RateLimiter } from "../auth/rate-limiter";
import { SessionService } from "../auth/session.service";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import type { Request } from "express";
import type { Redis } from "ioredis";

export { CreateLink };
export const OpenLink = z.strictObject({
  token: z.string().regex(/^[\w-]{43}$/),
  password: z.string().max(128).optional(),
  name: z.string().trim().min(1).max(64).optional(),
});
function derive(password: string, salt: string, length: number) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, length, (error, key) => (error ? reject(error) : resolve(key))),
  );
}
export async function encodePassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return salt + ":" + (await derive(password, salt, 64)).toString("hex");
}
export async function matchesPassword(password: string, encoded: string) {
  const [salt, digest] = encoded.split(":");
  return (
    !!salt &&
    !!digest &&
    /^[a-f0-9]{128}$/.test(digest) &&
    timingSafeEqual(await derive(password, salt, 64), Buffer.from(digest, "hex"))
  );
}
function summary(row: typeof shareLinks.$inferSelect) {
  return {
    id: row.id,
    permission: row.permission,
    allowAnonymous: row.allowAnonymous,
    prototype: !!row.prototypeBoard,
    protected: !!row.passwordHash,
    expiresAt: row.expiresAt,
  };
}
// Reserve a slot before scrypt so simultaneous attempts across API instances count too.
// Successful checks release their slot. Failed checks remain for ten minutes.
const RESERVE_ATTEMPT = `
local now = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - 600000)
if redis.call('ZCARD', KEYS[1]) >= 30 then
  local first = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.ceil((first[2] + 600000 - now) / 1000)
end
redis.call('ZADD', KEYS[1], now, ARGV[2])
redis.call('EXPIRE', KEYS[1], 600)
return 0
`;

@Injectable()
export class ShareLinksService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: ReturnType<typeof setInterval>;
  private readonly logger = new Logger(ShareLinksService.name);

  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      this.sweepGuests().catch((error: unknown) =>
        this.logger.warn(`Guest cleanup failed: ${String(error)}`),
      );
    }, 3600000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async sweepGuests() {
    const candidates = this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          sql`${users.email} = 'share:' || ${users.id}::text`,
          sql`${users.createdAt} < now() - interval '1 day'`,
          notExists(this.db.select().from(comments).where(eq(comments.authorId, users.id))),
          notExists(
            this.db
              .select()
              .from(commentThreads)
              .where(
                or(eq(commentThreads.createdBy, users.id), eq(commentThreads.resolvedBy, users.id)),
              ),
          ),
          notExists(
            this.db.select().from(commentReactions).where(eq(commentReactions.userId, users.id)),
          ),
        ),
      )
      .limit(500)
      .for("update", { skipLocked: true });
    await this.db.delete(users).where(inArray(users.id, candidates));
  }

  private guestId(req: Request, linkId: string) {
    const secure = this.config.SESSION_COOKIE_SECURE;
    const cookie = (secure ? "__Host-" : "") + "virta_guest";
    const previous = readCookie(req.headers.cookie, cookie);
    const secret = previous && /^[\w-]{43}$/.test(previous) ? previous : generateToken();
    req.res?.cookie(cookie, secret, sessionCookieOptions(secure, 30 * 86400));
    // A browser secret identifies a guest only within this link. It grants no access.
    const hex = hashToken(linkId + ":" + secret);
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      "8" + hex.slice(13, 16),
      "a" + hex.slice(17, 20),
      hex.slice(20, 32),
    ].join("-");
  }

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ProjectsService) private readonly projectsService: ProjectsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
    @Inject(AccessEventsService) private readonly events: AccessEventsService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}
  private async manage(
    db: Pick<Db, "select">,
    projectId: string,
    userId: string,
    agentWorkspace?: string,
    lock = false,
  ) {
    const { project, role, rootDocId } = await this.projectsService.resolve(
      db,
      projectId,
      userId,
      lock,
    );
    if (
      (agentWorkspace && project.workspaceId !== agentWorkspace) ||
      !can(role, "createProject") ||
      project.archivedAt
    )
      throw new ForbiddenError("Project management required");
    return { workspaceId: project.workspaceId, rootDocId };
  }
  async list(projectId: string, userId: string, agentWorkspace?: string) {
    await this.manage(this.db, projectId, userId, agentWorkspace);
    return (
      await this.db
        .select()
        .from(shareLinks)
        .where(and(eq(shareLinks.projectId, projectId), isNull(shareLinks.revokedAt)))
        .orderBy(desc(shareLinks.createdAt))
    ).map(summary);
  }
  async create(
    projectId: string,
    userId: string,
    input: z.infer<typeof CreateLink>,
    agentWorkspace?: string,
  ) {
    await this.limits.hit({ key: "share-create:" + userId, limit: 30, windowSeconds: 60 });
    const token = generateToken();
    const passwordHash = input.password ? await encodePassword(input.password) : null;
    return this.db.transaction(async (tx) => {
      const { workspaceId, rootDocId } = await this.manage(
        tx,
        projectId,
        userId,
        agentWorkspace,
        true,
      );
      if (input.prototype) {
        const { boardId, frameId } = input.prototype;
        const stored = await loadDocState(tx, rootDocId);
        const doc = new Y.Doc();
        try {
          if (stored) applyStoredDoc(doc, stored);
          const boards = projectDoc(doc).boards.toJSON();
          const board = boards[boardId];
          if (
            !Object.hasOwn(boards, boardId) ||
            !board ||
            (frameId && board.nodes[frameId]?.type !== "frame")
          )
            throw new ValidationError([
              {
                path: ["prototype"],
                code: "invalid_target",
                message: "Choose a board and frame in this project",
              },
            ]);
        } finally {
          doc.destroy();
        }
      }
      const [row] = await tx
        .insert(shareLinks)
        .values({
          projectId,
          createdBy: userId,
          permission: input.permission,
          allowAnonymous: input.permission === "comment" && input.allowAnonymous,
          prototypeBoard: input.prototype?.boardId,
          prototypeFrame: input.prototype?.frameId,
          passwordHash,
          tokenHash: hashToken(token),
          expiresAt: input.days ? new Date(Date.now() + input.days * 86400000) : null,
        })
        .returning();
      if (!row) throw new Error("Missing share link");
      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind: agentWorkspace ? "agent" : "user",
          action: "share.create",
          target: row.id,
          meta: { projectId, permission: row.permission, allowAnonymous: row.allowAnonymous },
        },
        tx,
      );
      return { ...summary(row), token };
    });
  }
  async revoke(projectId: string, userId: string, id: string, agentWorkspace?: string) {
    await this.db.transaction(async (tx) => {
      const { workspaceId } = await this.manage(tx, projectId, userId, agentWorkspace, true);
      const [row] = await tx
        .update(shareLinks)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(shareLinks.projectId, projectId),
            eq(shareLinks.id, id),
            isNull(shareLinks.revokedAt),
          ),
        )
        .returning({ id: shareLinks.id });
      if (!row) throw new NotFoundError("Link not found");
      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind: agentWorkspace ? "agent" : "user",
          action: "share.revoke",
          target: id,
          meta: { projectId },
        },
        tx,
      );
    });
    await this.events.changed({ projectId });
  }
  async open(req: Request, input: z.infer<typeof OpenLink>) {
    await this.limits.hit({ key: "share-open:" + req.ip, limit: 60, windowSeconds: 60 });
    const [entry] = await this.db
      .select({ link: shareLinks, workspaceId: projects.workspaceId })
      .from(shareLinks)
      .innerJoin(projects, eq(projects.id, shareLinks.projectId))
      .where(and(eq(shareLinks.tokenHash, hashToken(input.token)), isNull(projects.archivedAt)));
    const denied = new ForbiddenError("Share unavailable");
    if (!entry) throw denied;
    const { link, workspaceId } = entry;
    const deny = async (
      reason: "wrong_password" | "expired" | "revoked" | "locked",
      retry = 0,
    ): Promise<never> => {
      if (await this.redis.set("share-denied:" + link.id + ":" + reason, "1", "EX", 60, "NX"))
        await this.audit.record({
          workspaceId,
          actorId: null,
          actorKind: "user",
          action: "share.denied",
          target: link.id,
          meta: { projectId: link.projectId, reason },
        });
      if (retry)
        throw new RateLimitedError(retry, "Share link temporarily locked. Try again later.");
      throw denied;
    };
    if (link.revokedAt) return deny("revoked");
    if (shareTtl(link.expiresAt) <= 0) return deny("expired");
    const login = readCookie(
      req.headers.cookie,
      sessionCookieName(this.config.SESSION_COOKIE_SECURE),
    );
    const account = login ? await this.sessions.resolve(login) : null;
    const comment = link.permission === "comment";
    const needName = comment && !account && link.allowAnonymous;
    const signIn = comment && !account && !link.allowAnonymous;
    if (signIn || (needName && !input.name) || (link.passwordHash && !input.password))
      return { status: "challenge", password: !!link.passwordHash, needName, signIn };
    if (link.passwordHash) {
      await this.limits.hit({
        key: "share-password:" + link.id + ":" + req.ip,
        limit: 8,
        windowSeconds: 60,
      });
      const key = "share-failures:" + link.id;
      const attempt = randomUUID();
      const retry = Number(await this.redis.eval(RESERVE_ATTEMPT, 1, key, Date.now(), attempt));
      if (retry) return deny("locked", retry);
      if (!input.password || !(await matchesPassword(input.password, link.passwordHash)))
        return deny("wrong_password");
      await this.redis.zrem(key, attempt);
    }
    const userId = account ?? (needName ? this.guestId(req, link.id) : randomUUID());
    const [user] =
      account || needName
        ? await this.db.select({ name: users.name }).from(users).where(eq(users.id, userId))
        : [];
    const name = user?.name ?? input.name ?? "";
    const session = "share:" + generateToken();
    await this.audit.record({
      workspaceId,
      actorId: account ?? (needName ? userId : null),
      actorKind: "user",
      action: "share.open",
      target: link.id,
      meta: { projectId: link.projectId },
    });
    const ttl = shareTtl(link.expiresAt);
    if (ttl <= 0) return deny("expired");
    await this.redis.set(
      shareKey(session),
      JSON.stringify({
        linkId: link.id,
        userId,
        guestName: needName ? name : undefined,
        loginKey: account && login ? sessionKey(login) : null,
      }),
      "EX",
      ttl,
    );
    return {
      status: "ready",
      session,
      userId,
      name,
      expiresAt: link.expiresAt,
      projectId: link.projectId,
      boardId: link.prototypeBoard,
      frameId: link.prototypeFrame,
    };
  }
}
