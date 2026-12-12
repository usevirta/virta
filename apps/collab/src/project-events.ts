import {
  subscribeProjectEvents,
  type CollabProjectEventMessage,
  type ProjectEventEnvelope,
  type ProjectEventSubscriber,
} from "@virta/schema/project-events";
import type { ConnectionContext } from "./auth";
import type { Connection, Extension } from "@hocuspocus/server";

/**
 * Relays project events (`@virta/schema/project-events`, published by the API on Redis) to the
 * open editors of the project: every connection to the project's root document on this process
 * gets the event as a stateless `CollabProjectEventMessage`. Editors keep that connection open
 * for as long as the project is, so it is the project's live channel.
 *
 * Events name what changed, never data: a receiver reads the change through the API with its own
 * access, so relaying to every viewer of the project leaks nothing. An event published while the
 * subscriber is reconnecting is lost: once it is ready again, every tracked connection gets a
 * `resync` event and reads everything again (editors do the same after their own reconnection).
 */
/** A subscriber that reports when it is ready again after a reconnection (ioredis: `ready`). */
export interface ReconnectingSubscriber extends ProjectEventSubscriber {
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  on(event: "ready", listener: () => void): unknown;
  off(event: "message", listener: (channel: string, message: string) => void): unknown;
  off(event: "ready", listener: () => void): unknown;
}

const RESYNC: CollabProjectEventMessage = { type: "project_event", event: { type: "resync" } };

export class ProjectEventRelay {
  /** Root document connections per project id. */
  private readonly byProject = new Map<string, Set<Connection<ConnectionContext>>>();
  private unsubscribe: (() => Promise<void>) | null = null;
  private readonly onReady = () => {
    this.resync();
  };

  constructor(
    private readonly subscriber: ReconnectingSubscriber,
    private readonly channel?: string,
  ) {}

  /** Subscribes to project events; call before accepting connections. */
  async start(): Promise<void> {
    this.unsubscribe = await subscribeProjectEvents(
      this.subscriber,
      (envelope) => {
        this.relay(envelope);
      },
      this.channel,
    );
    // Subscribed, so the connection is ready: any later `ready` follows a reconnection.
    this.subscriber.on("ready", this.onReady);
  }

  async stop(): Promise<void> {
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = null;
    this.subscriber.off("ready", this.onReady);
    this.byProject.clear();
    if (unsubscribe) await unsubscribe();
  }

  /** Hocuspocus extension tracking the connections of project root documents. */
  readonly extension: Extension<ConnectionContext> = {
    connected: ({ context, connection }) => {
      this.track(context, connection);
      return Promise.resolve();
    },
  };

  /** Number of tracked connections; for tests and diagnostics. */
  get size(): number {
    let count = 0;
    for (const connections of this.byProject.values()) count += connections.size;
    return count;
  }

  private track(context: ConnectionContext, connection: Connection<ConnectionContext>): void {
    if (context.docKind !== "project" || context.owner.kind !== "project") return;
    const { projectId } = context.owner;
    let connections = this.byProject.get(projectId);
    if (!connections) {
      connections = new Set();
      this.byProject.set(projectId, connections);
    }
    connections.add(connection);
    connection.onClose(() => {
      const current = this.byProject.get(projectId);
      if (!current) return;
      current.delete(connection);
      if (current.size === 0) this.byProject.delete(projectId);
    });
  }

  private relay({ projectId, event }: ProjectEventEnvelope): void {
    // A resync only ever comes from this relay, never from the channel.
    if (event.type === "resync") return;
    const connections = this.byProject.get(projectId);
    if (!connections) return;
    const message: CollabProjectEventMessage = { type: "project_event", event };
    const payload = JSON.stringify(message);
    for (const connection of connections) connection.sendStateless(payload);
  }

  /** Events published while the subscriber was away are lost: every editor reads again. */
  private resync(): void {
    const payload = JSON.stringify(RESYNC);
    for (const connections of this.byProject.values()) {
      for (const connection of connections) connection.sendStateless(payload);
    }
  }
}
