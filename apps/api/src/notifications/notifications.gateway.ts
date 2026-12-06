import { Inject, Logger, type OnModuleDestroy } from "@nestjs/common";
import {
  WebSocketGateway,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
} from "@nestjs/websockets";
import { ACCESS_EVENTS_CHANNEL, parseAccessChanged } from "@virta/schema/access-events";
import {
  NOTIFICATIONS_SOCKET_PATH,
  NOTIFICATIONS_UNAUTHENTICATED_CLOSE,
  NotificationSocketMessage,
} from "@virta/schema/notifications";
import { peekSession, readCookie, sessionCookieName } from "@virta/schema/session";
import { z } from "zod";
import { SessionService } from "../auth/session.service";
import { CONFIG, type Config } from "../config/config";
import { REDIS } from "../redis/redis.module";
import { NotificationsService } from "./notifications.service";
import type { Redis } from "ioredis";
import type { IncomingMessage } from "node:http";
import type { WebSocket } from "ws";

/** Liveness ping and session re-check of every open socket. */
export const NOTIFICATIONS_SWEEP_MS = 30_000;

const Envelope = z.object({ userId: z.uuid(), message: NotificationSocketMessage });

type Client = { socket: WebSocket; userId: string; sessionId: string; alive: boolean };

/**
 * Pushes a user's notifications to their open tabs over a WebSocket on the API server
 * (14 · Stack). A socket is accepted only from the web app's origin with a valid session cookie,
 * and only ever receives messages addressed to that session's user. Messages come from a Redis
 * subscription (the multi-instance adapter: every instance receives every message and delivers
 * the ones for the sockets it holds); clients never send anything that is acted upon.
 */
@WebSocketGateway({ path: NOTIFICATIONS_SOCKET_PATH })
export class NotificationsGateway
  implements OnGatewayConnection<WebSocket>, OnGatewayDisconnect<WebSocket>, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationsGateway.name);
  private readonly clients = new Map<WebSocket, Client>();
  private readonly byUser = new Map<string, Set<Client>>();
  private subscriber: Redis | undefined;
  private subscribing: Promise<void> | undefined;
  private sweep: ReturnType<typeof setInterval> | undefined;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  async handleConnection(socket: WebSocket, request: IncomingMessage): Promise<void> {
    const refuse = () => {
      socket.close(NOTIFICATIONS_UNAUTHENTICATED_CLOSE, "unauthenticated");
    };
    // Cross-site WebSocket hijacking: browsers always send Origin on an upgrade.
    const { origin } = request.headers;
    if (origin !== undefined && origin !== new URL(this.config.WEB_URL).origin) {
      refuse();
      return;
    }
    const sessionId = readCookie(
      request.headers.cookie,
      sessionCookieName(this.config.SESSION_COOKIE_SECURE),
    );
    const userId = await this.authenticate(sessionId);
    if (!sessionId || userId === null) {
      refuse();
      return;
    }
    // Closed while the session was looked up.
    if (socket.readyState !== socket.OPEN) return;
    const client: Client = { socket, userId, sessionId, alive: true };
    socket.on("pong", () => {
      client.alive = true;
    });
    this.clients.set(socket, client);
    let set = this.byUser.get(userId);
    if (!set) this.byUser.set(userId, (set = new Set()));
    set.add(client);
    this.sweep ??= setInterval(() => void this.check(), NOTIFICATIONS_SWEEP_MS);
    socket.send(JSON.stringify({ type: "ready" } satisfies NotificationSocketMessage));
  }

  /** The session's user, with the Redis subscription in place; null when refused. */
  private async authenticate(sessionId: string | undefined): Promise<string | null> {
    if (!sessionId) return null;
    try {
      const userId = await this.sessions.resolve(sessionId);
      if (userId !== null) await this.ensureSubscribed();
      return userId;
    } catch (error) {
      this.logger.warn(
        `Notifications socket refused: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  handleDisconnect(socket: WebSocket): void {
    const client = this.clients.get(socket);
    if (!client) return;
    this.clients.delete(socket);
    const set = this.byUser.get(client.userId);
    set?.delete(client);
    if (set?.size === 0) this.byUser.delete(client.userId);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = undefined;
    const subscriber = this.subscriber;
    this.subscriber = undefined;
    this.subscribing = undefined;
    if (!subscriber) return;
    try {
      await subscriber.quit();
    } catch {
      subscriber.disconnect();
    }
  }

  /** Sockets currently open for `userId` on this instance. */
  connections(userId: string): number {
    return this.byUser.get(userId)?.size ?? 0;
  }

  /** Opened on the first authenticated socket, so an instance without clients holds no connection. */
  private ensureSubscribed(): Promise<void> {
    this.subscribing ??= (async () => {
      const subscriber = this.redis.duplicate();
      subscriber.on("error", (err: Error) => {
        this.logger.warn(err.message);
      });
      subscriber.on("message", (channel: string, raw: string) => {
        if (channel === this.notifications.channel) this.deliver(raw);
        else if (channel === ACCESS_EVENTS_CHANNEL) this.recheck(raw);
      });
      this.subscriber = subscriber;
      try {
        // Logout and session revocation publish an access event: close those sockets right away.
        await subscriber.subscribe(this.notifications.channel, ACCESS_EVENTS_CHANNEL);
      } catch (error) {
        // The next socket retries with a fresh connection: do not keep this one open.
        if (this.subscriber === subscriber) this.subscriber = undefined;
        subscriber.disconnect();
        throw error;
      }
    })().catch((error: unknown) => {
      this.subscribing = undefined;
      throw error;
    });
    return this.subscribing;
  }

  private deliver(raw: string): void {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = Envelope.safeParse(json);
    if (!parsed.success) return;
    const targets = this.byUser.get(parsed.data.userId);
    if (!targets) return;
    const data = JSON.stringify(parsed.data.message);
    for (const client of targets) {
      if (client.socket.readyState === client.socket.OPEN) client.socket.send(data);
    }
  }

  private recheck(raw: string): void {
    const userId = parseAccessChanged(raw)?.userId;
    if (userId === undefined) return;
    for (const client of this.byUser.get(userId) ?? []) void this.checkSession(client);
  }

  /** Drops sockets that stopped answering pings, and re-checks every session. */
  private async check(): Promise<void> {
    if (this.clients.size === 0) {
      clearInterval(this.sweep);
      this.sweep = undefined;
      return;
    }
    for (const client of [...this.clients.values()]) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
      await this.checkSession(client);
    }
  }

  /**
   * Closes the socket once its session ended (logout, expiry, revocation). Peeking does not
   * extend the session: an idle tab never keeps it alive.
   */
  private async checkSession(client: Client): Promise<void> {
    try {
      const lifetime = { absoluteTtlSeconds: this.config.SESSION_ABSOLUTE_TTL };
      const userId = await peekSession(this.redis, client.sessionId, lifetime);
      if (userId !== client.userId) client.socket.close(NOTIFICATIONS_UNAUTHENTICATED_CLOSE);
    } catch {
      // Redis unavailable: keep the socket, the next sweep checks again.
    }
  }
}
