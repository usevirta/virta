/**
 * Snapshot replay and recording in the frame (05 · Execution, M6-06; 05 · Recorder, M6-08), with
 * the snapshot engine: a second bundle the host composes before the runtime only when the document
 * has a snapshot to replay or record (see `engine-api.ts`), so this module imports no engine code.
 *
 * The host composes the snapshot into the document (`SNAPSHOT_ATTRIBUTE` on `<html>`, see
 * `SnapshotConfig`); every load of the document, after an html or js edit included, replays it.
 * `startSnapshot` runs from the runtime script in `<head>`, so determinism (`Page.deterministic`)
 * is in place before the first page script. The replay starts once the page has loaded and
 * settled; its outcome is posted as `snapshotReady` or `snapshotError`, then the page goes back to
 * real time (`release`), so it runs normally on the board and in interaction mode. On the virtual
 * clock each action advances page time by two frames (32 ms) while settling. A document that
 * records starts the recorder once the replay is done (`recording` true), streams every action as
 * `recordedAction` and ends with the final scroll positions on `stopRecording` (`recording` false);
 * a recording that reaches the limits is reported `truncated` at once.
 * When the engine did not load (network, integrity), the snapshot fails outside any action.
 *
 * Known limit: frames load as `about:srcdoc`, whose URL cannot change, so `navigate` with a
 * `query` does not change `location.search`. The page gets the `popstate` a router listens to,
 * but reads the old query; the new URL is only known to the engine (`pageUrl`). A `navigate` with
 * a `hash` works as in a browser.
 */
import { SNAPSHOT_ENGINE_KEY } from "./engine-api";
import {
  MAX_SNAPSHOT_REASON_LENGTH,
  MAX_SNAPSHOT_REPAIRS,
  SNAPSHOT_ATTRIBUTE,
  SNAPSHOT_ENGINE_UNAVAILABLE,
} from "./messages";
import type { SnapshotEngine } from "./engine-api";
import type { FrameMessageBody, SnapshotConfig } from "./messages";
import type { Recorder } from "./recorder";

/** The snapshot as the engine takes it (`Pick<Snapshot, "id" | "actions">`). */
type ReplayedSnapshot = Parameters<SnapshotEngine["prepareSnapshot"]>[1];

/** The engine the host composed before the runtime, or null when the document has none. */
export function snapshotEngine(win: Window): SnapshotEngine | null {
  const engine = (win as unknown as Record<symbol, unknown>)[Symbol.for(SNAPSHOT_ENGINE_KEY)];
  return typeof engine === "object" && engine !== null ? (engine as SnapshotEngine) : null;
}

/** The config composed into the document, or null when there is none or it is malformed. */
export function readSnapshotConfig(doc: Document): SnapshotConfig | null {
  const root = doc.documentElement;
  const text = root.getAttribute(SNAPSHOT_ATTRIBUTE);
  // Page scripts never see it.
  root.removeAttribute(SNAPSHOT_ATTRIBUTE);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { seed, deterministic, actions, record, rejectSecretFields } = value as Record<
    string,
    unknown
  >;
  // The actions themselves are checked by the host; a malformed one fails where it runs.
  if (typeof seed !== "string" || typeof deterministic !== "boolean" || !Array.isArray(actions))
    return null;
  return {
    seed,
    deterministic,
    actions,
    ...(record === true && { record }),
    ...(rejectSecretFields === true && { rejectSecretFields }),
  };
}

const reasonOf = (error: unknown) =>
  (typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error)
  ).slice(0, MAX_SNAPSHOT_REASON_LENGTH);

/** The snapshot of a document, once started: its outcome, and the recording it may start. */
export interface StartedSnapshot {
  /** Resolves once the outcome is posted (at once without a snapshot); never rejects. */
  replayed: Promise<void>;
  /** Ends a recording in progress; does nothing otherwise. */
  stopRecording(): void;
}

/**
 * Prepares the replay of the document's snapshot, synchronously, and starts it with `engine`. A
 * failure to prepare (no engine, determinism) is reported as a `snapshotError` outside any action,
 * and the runtime goes on starting.
 */
export function startSnapshot(
  win: Window,
  post: (body: FrameMessageBody) => void,
  engine: SnapshotEngine | null = snapshotEngine(win),
): StartedSnapshot {
  const config = readSnapshotConfig(win.document);
  let recorder: Recorder | null = null;
  let stopped = false;
  let count = 0;
  const stopRecording = (): void => {
    if (stopped || !config?.record) return;
    stopped = true;
    const result = recorder?.stop() ?? { count: 0, truncated: false };
    recorder = null;
    post({ type: "recording", recording: false, ...result });
  };
  if (!config) return { replayed: Promise.resolve(), stopRecording };
  const replayed = replay(win, post, engine, config).then((ok) => {
    if (!ok || !engine || !config.record || stopped) return;
    // The recorder keeps within the limits of the protocol and says when it stops recording.
    recorder = engine.createRecorder(
      win,
      (index, action) => {
        count = Math.max(count, index + 1);
        post({ type: "recordedAction", index, action });
      },
      () => {
        post({ type: "recording", recording: true, count, truncated: true });
      },
    );
    post({ type: "recording", recording: true, count: 0, truncated: false });
  });
  return { replayed, stopRecording };
}

/** Replays the snapshot of `config`; true when it ran to its end. */
async function replay(
  win: Window,
  post: (body: FrameMessageBody) => void,
  engine: SnapshotEngine | null,
  config: SnapshotConfig,
): Promise<boolean> {
  let prepared: ReturnType<SnapshotEngine["prepareSnapshot"]> | undefined;
  try {
    if (!engine) throw new Error(SNAPSHOT_ENGINE_UNAVAILABLE);
    // Runs before the first `await`, so still before any page script.
    prepared = engine.prepareSnapshot(
      win,
      // Validated by the host against the schema; unknown action types are skipped and reported.
      { id: config.seed, actions: config.actions } as ReplayedSnapshot,
      { deterministic: config.deterministic, seed: config.seed },
    );
    const { size, repairs, failure } = await prepared.run({
      rejectSecretFields: config.rejectSecretFields,
    });
    const kept = repairs.slice(0, MAX_SNAPSHOT_REPAIRS);
    post(
      failure
        ? {
            type: "snapshotError",
            actionIndex: failure.actionIndex,
            reason: reasonOf(failure.reason),
            repairs: kept,
          }
        : { type: "snapshotReady", size, repairs: kept },
    );
    return !failure;
  } catch (error) {
    post({ type: "snapshotError", actionIndex: null, reason: reasonOf(error), repairs: [] });
    return false;
  } finally {
    prepared?.release();
  }
}
