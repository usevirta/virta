import { Inject, Injectable, Logger } from "@nestjs/common";
import { notifications, type Db } from "@virta/schema/db";
import { NotFoundError, ValidationError } from "@virta/schema/errors";
import {
  NOTIFICATIONS_CHANNEL,
  type Notification,
  type NotificationPage,
  type NotificationSocketMessage,
} from "@virta/schema/notifications";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import type { Redis } from "ioredis";

export const NOTIFICATIONS_DEFAULT_LIMIT = 30;
export const NOTIFICATIONS_MAX_LIMIT = 100;

/** What travels on the Redis channel: one socket message for every connection of `userId`. */
export type NotificationEnvelope = { userId: string; message: NotificationSocketMessage };

type Row = typeof notifications.$inferSelect;
type Cursor = { ts: string; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeCursor(raw: string): Cursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const { ts, id } = parsed as Partial<Cursor>;
    const validTs = typeof ts === "string" && /^[0-9: .+\-T]{10,40}$/.test(ts);
    return validTs && typeof id === "string" && UUID.test(id) ? { ts, id } : null;
  } catch {
    return null;
  }
}

export function toNotification(row: Row): Notification {
  return {
    id: row.id,
    kind: row.kind,
    payload: row.payload,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * In-app notifications (02 · `notifications`). Every change is persisted first and then
 * published on Redis; each API instance's gateway delivers it to the sockets of the recipient it
 * holds, so the fan-out works with any number of instances. A user only ever reads or changes
 * their own rows: every query is scoped by `user_id`.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  readonly channel: string;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) config: Config,
  ) {
    this.channel = `${config.REDIS_KEY_PREFIX}${NOTIFICATIONS_CHANNEL}`;
  }

  /** Persists a notification for `userId` and pushes it to their connected clients. */
  async notify(
    userId: string,
    kind: string,
    payload: Record<string, unknown>,
  ): Promise<Notification> {
    const [row] = await this.db.insert(notifications).values({ userId, kind, payload }).returning();
    if (!row) throw new Error("Notification insert returned no row");
    const notification = toNotification(row);
    await this.pushCreated(userId, notification);
    return notification;
  }

  async pushCreated(userId: string, notification: Notification) {
    await this.publish({ userId, message: { type: "notification", notification } });
  }

  /**
   * Merges `patch` into the payload of one of `userId`'s notifications and marks it read (e.g. a
   * lock request that was answered), pushing the new version. Missing rows are ignored.
   */
  async resolve(userId: string, id: string, patch: Record<string, unknown>): Promise<void> {
    const [row] = await this.db
      .update(notifications)
      .set({
        payload: sql`${notifications.payload} || ${JSON.stringify(patch)}::jsonb`,
        readAt: sql`coalesce(${notifications.readAt}, now())`,
      })
      .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
      .returning();
    if (!row) return;
    await this.publish({
      userId,
      message: { type: "notification", notification: toNotification(row) },
    });
  }

  /** Newest first, keyset-paginated on (created_at, id), with the user's unread count. */
  async list(
    userId: string,
    query: { limit: number; unread?: boolean | undefined; cursor?: string | undefined },
  ): Promise<NotificationPage> {
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    if (query.cursor !== undefined && cursor === null) {
      throw new ValidationError([
        { path: ["cursor"], code: "invalid_cursor", message: "Invalid cursor" },
      ]);
    }
    const before = cursor
      ? sql`(${notifications.createdAt}, ${notifications.id}) < (${cursor.ts}::timestamptz, ${cursor.id}::uuid)`
      : undefined;
    const [rows, [unread]] = await Promise.all([
      this.db
        .select({ row: notifications, cursorTs: sql<string>`${notifications.createdAt}::text` })
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, userId),
            query.unread ? isNull(notifications.readAt) : undefined,
            before,
          ),
        )
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(query.limit + 1),
      this.db
        .select({ n: count() })
        .from(notifications)
        .where(and(eq(notifications.userId, userId), isNull(notifications.readAt))),
    ]);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => toNotification(r.row)),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({ ts: last.cursorTs, id: last.row.id })
          : null,
      unread: unread?.n ?? 0,
    };
  }

  /** Sets `read_at` (kept when already read). Another user's id is `not_found`. */
  async markRead(userId: string, id: string): Promise<Notification> {
    return (await this.markOneRead(userId, id)).item;
  }

  async markOneRead(userId: string, id: string) {
    const owned = and(eq(notifications.id, id), eq(notifications.userId, userId));
    const [changed] = await this.db
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(and(owned, isNull(notifications.readAt)))
      .returning();
    const row = changed ?? (await this.db.select().from(notifications).where(owned))[0];
    if (!row) throw new NotFoundError("Notification not found");
    if (changed) await this.publish({ userId, message: { type: "read", ids: [row.id] } });
    return { item: toNotification(row), updated: changed ? 1 : 0 };
  }

  /** Marks every unread notification of the user as read; returns how many changed. */
  async markAllRead(userId: string): Promise<number> {
    const rows = await this.db
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    if (rows.length > 0) await this.publish({ userId, message: { type: "read", ids: null } });
    return rows.length;
  }

  /**
   * The row is already committed: a failed publish only delays delivery until the client lists
   * again (on reconnect or when the list opens), so it is logged, never thrown.
   */
  private async publish(envelope: NotificationEnvelope): Promise<void> {
    try {
      await this.redis.publish(this.channel, JSON.stringify(envelope));
    } catch (error) {
      this.logger.warn(
        `Publishing a notification failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
