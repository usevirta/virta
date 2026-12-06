import { documentName, parseDocumentName } from "@virta/schema";
import { Batcher, type RetryPolicy } from "./batcher";
import { loadDocument, SYSTEM_ACTOR, toLoadError } from "./load";
import { createDocStore, type ActorRef, type DocStore, type PendingUpdate } from "./store";
import type { ConnectionContext } from "../auth";
import type { Document, Extension } from "@hocuspocus/server";
import type { Db } from "@virta/schema/db";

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

export type PersistenceOptions = {
  db: Db;
  /** Flush buffered updates this long after the first one (02 §3: 2 s). */
  flushIntervalMs: number;
  /** Flush as soon as this many updates are buffered (02 §3: 100). */
  flushMaxUpdates: number;
  retry?: RetryPolicy;
  /** Warn when a document has more than this many unpersisted updates (e.g. database outage). */
  backlogWarnThreshold?: number;
  /** Called after each batch of updates of a document has been written to Postgres. */
  onPersisted?: (docId: string, count: number) => void;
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
};

const DEFAULT_RETRY: RetryPolicy = { initialDelayMs: 500, maxDelayMs: 30_000 };
const DEFAULT_BACKLOG_WARN_THRESHOLD = 10_000;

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
 * `onAuthenticate`; service connections and server-side transactions have no user identity.
 */
export function actorOf(context: unknown): ActorRef {
  const actor = (context as Partial<ConnectionContext> | undefined)?.actor;
  return actor?.kind === "user" ? { actorId: actor.userId, actorKind: "user" } : SYSTEM_ACTOR;
}

function docIdOf(documentName: string): string {
  const docId = parseDocumentName(documentName);
  if (docId === null) throw new Error(`Invalid document name ${documentName}`);
  return docId;
}

/**
 * Postgres persistence (02 §3). On load: latest checkpoint, then the updates after it in id
 * order, then the schema migration. On change: updates are buffered per document with their
 * actor and appended to `doc_updates` in batches. Buffers are flushed when the last connection
 * leaves, before a document is unloaded and on server shutdown; a failed flush keeps the buffer
 * and retries, so updates are never dropped.
 */
export function createPersistence(options: PersistenceOptions): Persistence {
  const store: DocStore = options.store ?? createDocStore(options.db);
  const backlogThreshold = options.backlogWarnThreshold ?? DEFAULT_BACKLOG_WARN_THRESHOLD;
  const log = options.log ?? writeLog;
  const retry = options.retry ?? DEFAULT_RETRY;
  // Keyed by document instance: a document unloaded and loaded again gets a fresh buffer.
  const batchers = new Map<Document, Batcher<PendingUpdate>>();

  const batcherFor = (document: Document): Batcher<PendingUpdate> => {
    let batcher = batchers.get(document);
    if (batcher) return batcher;
    const docId = docIdOf(document.name);
    batcher = new Batcher<PendingUpdate>({
      write: async (updates) => {
        await store.append(docId, updates);
        options.onPersisted?.(docId, updates.length);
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
    });
    batchers.set(document, batcher);
    return batcher;
  };

  const flushAll = async () => {
    await Promise.all([...batchers.values()].map((batcher) => batcher.flush()));
  };

  const flushDoc = async (docId: string) => {
    const name = documentName(docId);
    const matching = [...batchers].filter(([document]) => document.name === name);
    await Promise.all(matching.map(([, batcher]) => batcher.flush()));
    return matching.length > 0;
  };

  const pendingByDoc = () => {
    const pending: Record<string, number> = {};
    for (const [document, batcher] of batchers) {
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
      batcherFor(document);
    },

    // Called synchronously for every applied update, in order; the initial state applied while
    // loading is not reported here, so it is never written back.
    onChange({ document, update, context }) {
      batcherFor(document).push({ update, actor: actorOf(context) });
      return Promise.resolve();
    },

    async onDisconnect({ document, clientsCount }) {
      if (clientsCount === 0) await batchers.get(document)?.flush();
    },

    async beforeUnloadDocument({ document }) {
      await batchers.get(document)?.flush();
    },

    async afterUnloadDocument({ instance, documentName }) {
      for (const [document, batcher] of batchers) {
        if (document.name !== documentName || instance.documents.get(documentName) === document) {
          continue;
        }
        await batcher.flush();
        batcher.dispose();
        batchers.delete(document);
      }
    },

    async onDestroy() {
      await flushAll();
    },
  };
}
