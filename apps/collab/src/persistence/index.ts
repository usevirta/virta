import { isTransactionOrigin } from "@hocuspocus/server";
import { documentName, parseDocumentName, type CollabPersistenceMessage } from "@virta/schema";
import * as Y from "yjs";
import { addWriteVeto } from "../write-gate";
import { Batcher, type RetryPolicy } from "./batcher";
import { loadDocument, SYSTEM_ACTOR, toLoadError } from "./load";
import {
  addressedDocument,
  notApplied,
  statelessFrame,
  SYNC_STEP_2,
  SYNC_UPDATE,
  updateAddress,
} from "./refusal";
import { createDocStore, type ActorRef, type DocStore, type PendingUpdate } from "./store";
import type { ConnectionContext } from "../auth";
import type { Connection, Document, Extension } from "@hocuspocus/server";
import type { Db } from "@virta/schema/db";

export const PERSISTED_COPY = Symbol("persisted library copy");

export { Batcher, type RetryPolicy } from "./batcher";
export {
  DocumentLoadError,
  hydrate,
  loadDocument,
  SYSTEM_ACTOR,
  toLoadError,
  type LoadFailureReason,
} from "./load";
export {
  createCompactionQueue,
  createCompactionScheduler,
  type CompactionQueue,
  type CompactionScheduler,
} from "./enqueue-compaction";
export { createDocStore, type ActorRef, type DocStore, type PendingUpdate } from "./store";

const committedOrigins = new WeakSet<object>();

/** Broadcast a local transaction whose exact update already committed to doc_updates. */
export function applyCommittedUpdate(doc: Y.Doc, update: Uint8Array, context: ConnectionContext) {
  const origin = { source: "local", context };
  committedOrigins.add(origin);
  Y.applyUpdate(doc, update, origin);
}

export type PersistenceOptions = {
  db: Db;
  /** Flush buffered updates this long after the first one (02 §3: 2 s). */
  flushIntervalMs: number;
  /** Flush as soon as this many updates are buffered (02 §3: 100). */
  flushMaxUpdates: number;
  retry?: RetryPolicy;
  /** Warn when a document has more than this many unpersisted updates (e.g. database outage). */
  backlogWarnThreshold?: number;
  /**
   * Bounds the unpersisted updates of one document. A client update that would pass it is refused,
   * and so is every later one (`accepts`) until the buffer has drained to half of both bounds.
   */
  docLimit?: { updates: number; bytes: number };
  /**
   * Bounds the unpersisted update bytes of all documents together. A client update that would pass
   * it is refused, and so is every later one of any document until they have drained to half.
   */
  maxBufferedBytes?: number;
  onLoaded?: (document: Document) => void;
  /** Called after each batch of updates of a document has been written to Postgres. */
  onPersisted?: (docId: string, count: number, document: Document, caughtUp: boolean) => void;
  /** Storage of documents and updates; defaults to Postgres through `db`. */
  store?: DocStore;
  /** Structured log sink; defaults to JSON lines on stderr. */
  log?: (entry: LogEntry) => void;
};

export type LogEntry = { level: "warn" | "error"; message: string } & Record<string, unknown>;

export type Persistence = Extension<ConnectionContext> & {
  /** Persists every buffered update of every loaded document. */
  flushAll(): Promise<void>;
  /**
   * Persists the buffered updates of one document. Resolves false when this server holds no state
   * of it (then the persisted state is already current), true once everything is written.
   */
  flushDoc(docId: string): Promise<boolean>;
  /** Unpersisted updates per document id, for documents that have any. */
  pendingByDoc(): Record<string, number>;
  /**
   * Whether updates of a document are applied now: false while its buffer, or all buffers
   * together, are full.
   */
  accepts(documentName: string): boolean;
  /**
   * The answer to a client message carrying updates of a document that refuses them, sent instead
   * of processing it (server.ts): the persistence state, then "not applied". Null for any other
   * message, which goes on (its updates are still checked when applied).
   */
  refusal(data: Uint8Array): Uint8Array[] | null;
  /** Unpersisted update bytes of all documents; for tests and diagnostics. */
  bufferedBytes(): number;
};

const DEFAULT_RETRY: RetryPolicy = { initialDelayMs: 500, maxDelayMs: 30_000 };
const DEFAULT_BACKLOG_WARN_THRESHOLD = 10_000;
const DEFAULT_DOC_LIMIT = { updates: 50_000, bytes: 64 * 1024 * 1024 };
const DEFAULT_MAX_BUFFERED_BYTES = 256 * 1024 * 1024;

/** One loaded document's write buffer and who waits for it. */
type DocBuffer = {
  batcher: Batcher<PendingUpdate>;
  /** Updates buffered and updates persisted so far: the n-th one is saved once `persisted >= n`. */
  pushed: number;
  persisted: number;
  /** Connections told their edits are not saved yet, with the number of the update they wait for. */
  waiting: Map<Connection, number>;
};

/** Writes a structured log entry as one JSON line on stderr. */
export function writeLog(entry: LogEntry): void {
  const { level, message, ...rest } = entry;
  process.stderr.write(
    `${JSON.stringify({ level, time: new Date().toISOString(), message, ...rest })}\n`,
  );
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The actor recorded for an update. Connection updates carry the context set by
 * `onAuthenticate`; service connections and server-side transactions have no actor identity.
 */
export function actorOf(context: unknown): ActorRef {
  const actor = (context as Partial<ConnectionContext> | undefined)?.actor;
  if (actor?.kind === "user") return { actorId: actor.userId, actorKind: "user" };
  // Agents are recorded as their session, which leads to the credential and the user.
  if (actor?.kind === "agent") return { actorId: actor.agentSessionId, actorKind: "agent" };
  return SYSTEM_ACTOR;
}

/** The context of the connection or local transaction an update comes from, as `onChange` has it. */
function originContext(origin: unknown): unknown {
  if (!isTransactionOrigin(origin)) return undefined;
  if (origin.source === "connection") return origin.connection.context;
  return origin.source === "local" ? origin.context : undefined;
}

function originConnection(origin: unknown): Connection | undefined {
  return isTransactionOrigin(origin) && origin.source === "connection"
    ? origin.connection
    : undefined;
}

function docIdOf(documentName: string): string {
  const docId = parseDocumentName(documentName);
  if (docId === null) throw new Error(`Invalid document name ${documentName}`);
  return docId;
}

const refusingState: CollabPersistenceMessage = {
  type: "persistence",
  saved: false,
  accepting: false,
};

/**
 * Postgres persistence (02 §3). On load: latest checkpoint, then the updates after it in id
 * order, then the schema migration. On change: updates are buffered per document with their
 * actor and appended to `doc_updates` in batches. Buffers are flushed when the last connection
 * leaves, before a document is unloaded and on server shutdown; a failed flush keeps the buffer
 * and retries, so updates are never dropped.
 *
 * Backpressure: buffers are bounded per document (updates and bytes) and together (bytes), checked
 * with each client update's size right before it is applied (write-gate.ts): one that would pass
 * a bound is refused ("not applied"), and so is every later update of the document (of every
 * document, for the global bound) until the buffers have drained to half, e.g. once a database
 * outage ends. The connections are told `accepting: false` before any update is refused, so the
 * clients keep their edits; then `accepting: true`, and they send what the server lacks again.
 * An empty buffer admits any update, so none is refused forever: the bound is then passed by that
 * update alone, at most one message (`COLLAB_MAX_MESSAGE_BYTES`). Server-side changes are never
 * refused.
 *
 * Durability: each connection is told `saved: false` before the answer to its first unsaved
 * update, and `saved: true` once everything it got applied is in Postgres (with what was buffered
 * when it opened, which may come from the same client's previous connection). See
 * `CollabPersistenceMessage`.
 */
export function createPersistence(options: PersistenceOptions): Persistence {
  const store: DocStore = options.store ?? createDocStore(options.db);
  const backlogThreshold = options.backlogWarnThreshold ?? DEFAULT_BACKLOG_WARN_THRESHOLD;
  const docLimit = options.docLimit ?? DEFAULT_DOC_LIMIT;
  const maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
  const log = options.log ?? writeLog;
  const retry = options.retry ?? DEFAULT_RETRY;
  // Keyed by document instance: a document unloaded and loaded again gets a fresh buffer.
  const buffers = new Map<Document, DocBuffer>();
  /** Documents whose buffer is full; a new instance of the same name refuses updates too. */
  const fullDocs = new Set<Document>();
  /** Connections already told the state of their document. */
  const greeted = new WeakSet<Connection>();
  /** Size of the update a connection is about to apply, from `beforeSync`. */
  const incoming = new WeakMap<Connection, number>();
  let bufferedBytes = 0;
  /** All buffers together are full. */
  let overBudget = false;

  const accepts = (name: string) =>
    !overBudget && ![...fullDocs].some((document) => document.name === name);

  const tell = (connection: Connection, document: Document) => {
    const message: CollabPersistenceMessage = {
      type: "persistence",
      saved: !buffers.get(document)?.waiting.has(connection),
      accepting: accepts(document.name),
    };
    connection.sendStateless(JSON.stringify(message));
  };

  /** Tells every connection of the documents named `name` (of every document without a name). */
  const announce = (name?: string) => {
    for (const document of buffers.keys()) {
      if (name !== undefined && document.name !== name) continue;
      for (const connection of document.getConnections()) tell(connection, document);
    }
  };

  const countBytes = (delta: number) => {
    bufferedBytes += delta;
    if (!overBudget || bufferedBytes > maxBufferedBytes / 2) return;
    overBudget = false;
    announce();
  };

  /**
   * Whether an update of `size` bytes from a client may be applied to `document` now. When it may
   * not, the buffer it does not fit in turns full and every connection concerned is told so,
   * before the update is refused. Like the batcher, an empty budget admits any update.
   */
  const admit = (document: Document, size: number) => {
    const buffer = buffers.get(document);
    if (buffer === undefined) return true;
    if (!overBudget && bufferedBytes > 0 && bufferedBytes + size > maxBufferedBytes) {
      overBudget = true;
      log({
        level: "warn",
        message: "Unpersisted document updates fill the buffer budget, refusing updates",
        bytes: bufferedBytes,
        limit: maxBufferedBytes,
      });
      announce();
    }
    return accepts(document.name) && buffer.batcher.admit(size);
  };

  /**
   * First sight of a connection: it learns the state of its document, and its updates are checked
   * against the buffers right before they are applied, with no await in between.
   */
  const greet = (connection: Connection, document: Document) => {
    if (greeted.has(connection)) return;
    greeted.add(connection);
    addWriteVeto(connection, () => {
      const size = incoming.get(connection);
      incoming.delete(connection);
      return size !== undefined && !admit(document, size);
    });
    const buffer = buffers.get(document);
    if (buffer === undefined) return;
    // What is buffered may come from this client's previous connection: wait for it too.
    if (buffer.pushed > buffer.persisted) buffer.waiting.set(connection, buffer.pushed);
    connection.onClose(() => {
      buffer.waiting.delete(connection);
    });
    tell(connection, document);
  };

  /** Buffers an applied update; runs inside the transaction, before the client gets its answer. */
  const record = (document: Document, update: Uint8Array, origin: unknown) => {
    if (typeof origin === "object" && origin !== null && committedOrigins.has(origin)) return;
    const buffer = buffers.get(document);
    if (buffer === undefined) return;
    buffer.pushed += 1;
    const connection = originConnection(origin);
    const told = connection === undefined || buffer.waiting.has(connection);
    if (connection) buffer.waiting.set(connection, buffer.pushed);
    buffer.batcher.push({ update, actor: actorOf(originContext(origin)) });
    countBytes(update.byteLength);
    if (!told) tell(connection, document);
  };

  const bufferFor = (document: Document): DocBuffer => {
    const existing = buffers.get(document);
    if (existing) return existing;
    const docId = docIdOf(document.name);
    const buffer: DocBuffer = {
      batcher: new Batcher<PendingUpdate>({
        write: async (updates) => {
          await store.append(docId, updates);
          options.onPersisted?.(
            docId,
            updates.length,
            document,
            buffer.persisted + updates.length === buffer.pushed,
          );
          buffer.persisted += updates.length;
          countBytes(-updates.reduce((sum, { update }) => sum + update.byteLength, 0));
          for (const [connection, last] of buffer.waiting) {
            if (last > buffer.persisted) continue;
            buffer.waiting.delete(connection);
            tell(connection, document);
          }
        },
        maxItems: options.flushMaxUpdates,
        intervalMs: options.flushIntervalMs,
        retry,
        onWriteError: (error, details) => {
          log({
            level: "error",
            message: "Persisting document updates failed, retrying",
            docId,
            ...details,
            error: errorMessage(error),
          });
        },
        backlog: {
          threshold: backlogThreshold,
          onExceeded: (pending) => {
            log({
              level: "warn",
              message: "Unpersisted document updates exceed the backlog threshold",
              docId,
              pending,
              threshold: backlogThreshold,
            });
          },
        },
        limit: {
          items: docLimit.updates,
          bytes: docLimit.bytes,
          sizeOf: ({ update }) => update.byteLength,
          onFullChange: (full) => {
            if (full) {
              fullDocs.add(document);
              log({
                level: "warn",
                message: "Unpersisted document updates fill the document buffer, refusing updates",
                docId,
                pending: buffer.batcher.pending,
                bytes: buffer.batcher.bytes,
              });
            } else {
              fullDocs.delete(document);
            }
            announce(document.name);
          },
        },
      }),
      pushed: 0,
      persisted: 0,
      waiting: new Map(),
    };
    buffers.set(document, buffer);
    return buffer;
  };

  const flushAll = async () => {
    await Promise.all([...buffers.values()].map(({ batcher }) => batcher.flush()));
  };

  const flushDoc = async (docId: string) => {
    const name = documentName(docId);
    const matching = [...buffers].filter(([document]) => document.name === name);
    await Promise.all(matching.map(([, { batcher }]) => batcher.flush()));
    return matching.length > 0;
  };

  const pendingByDoc = () => {
    const pending: Record<string, number> = {};
    for (const [document, { batcher }] of buffers) {
      if (batcher.pending === 0) continue;
      const docId = docIdOf(document.name);
      pending[docId] = (pending[docId] ?? 0) + batcher.pending;
    }
    return pending;
  };

  return {
    extensionName: "virta-persistence",
    flushAll,
    flushDoc,
    pendingByDoc,
    accepts,
    bufferedBytes: () => bufferedBytes,

    refusal(data) {
      const address = updateAddress(data);
      if (address === null || accepts(addressedDocument(address))) return null;
      return [statelessFrame(address, JSON.stringify(refusingState)), notApplied(address)];
    },

    async onLoadDocument({ documentName, document }) {
      const docId = docIdOf(documentName);
      try {
        await loadDocument(store, docId, document);
      } catch (error) {
        const refusal = toLoadError(error);
        log({
          level: "error",
          message: "Loading document failed",
          docId,
          reason: refusal.reason,
          error: errorMessage(error),
        });
        throw refusal;
      }
      bufferFor(document);
    },

    // Every update applied from now on, in order; the state applied while loading is never
    // written back. Unlike `onChange` (a later microtask), the listener runs inside the
    // transaction, so a connection learns its edit is unsaved before it gets the answer.
    afterLoadDocument({ document }) {
      options.onLoaded?.(document);
      document.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin !== PERSISTED_COPY) record(document, update, origin);
      });
      return Promise.resolve();
    },

    // Runs before the first message of a connection is applied (its queued sync step 1 is
    // answered after this), and for later messages too.
    beforeHandleMessage({ connection, document }) {
      greet(connection, document);
      return Promise.resolve();
    },

    connected({ connection }) {
      greet(connection, connection.document);
      return Promise.resolve();
    },

    // The size the update will be checked with when it is applied: the update the client sent
    // (what it adds to the buffer may differ slightly, by structs it completes).
    beforeSync({ connection, type, payload }) {
      if (type === SYNC_STEP_2 || type === SYNC_UPDATE)
        incoming.set(connection, payload.byteLength);
      return Promise.resolve();
    },

    async onDisconnect({ document, clientsCount }) {
      if (clientsCount === 0) await buffers.get(document)?.batcher.flush();
    },

    async beforeUnloadDocument({ document }) {
      await buffers.get(document)?.batcher.flush();
    },

    async afterUnloadDocument({ instance, documentName }) {
      for (const [document, { batcher }] of buffers) {
        if (document.name !== documentName || instance.documents.get(documentName) === document) {
          continue;
        }
        await batcher.flush();
        batcher.dispose();
        buffers.delete(document);
        fullDocs.delete(document);
      }
    },

    async onDestroy() {
      await flushAll();
    },
  };
}
