/**
 * Snapshot replay in the frame (05 · Execution, M6-06), with the engine of `@virta/snapshot`.
 *
 * The host composes the snapshot into the document (`SNAPSHOT_ATTRIBUTE` on `<html>`, see
 * `SnapshotConfig`); every load of the document, after an html or js edit included, replays it.
 * `startSnapshot` runs from the runtime script in `<head>`, so determinism (`Page.deterministic`)
 * is in place before the first page script. The replay starts once the page has loaded and
 * settled; its outcome is posted as `snapshotReady` or `snapshotError`, then the page goes back to
 * real time (`release`), so it runs normally on the board and in interaction mode. On the virtual
 * clock each action advances page time by two frames (32 ms) while settling.
 *
 * Known limit: frames load as `about:srcdoc`, whose URL cannot change, so `navigate` with a
 * `query` does not change `location.search`. The page gets the `popstate` a router listens to,
 * but reads the old query; the new URL is only known to the engine (`pageUrl`). A `navigate` with
 * a `hash` works as in a browser.
 */
import { prepareSnapshot } from "@virta/snapshot";
import { MAX_SNAPSHOT_REASON_LENGTH, MAX_SNAPSHOT_REPAIRS, SNAPSHOT_ATTRIBUTE } from "./messages";
import type { FrameMessageBody, SnapshotConfig } from "./messages";

/** The snapshot as the engine takes it (`Pick<Snapshot, "id" | "actions">`). */
type ReplayedSnapshot = Parameters<typeof prepareSnapshot>[1];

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
  const { seed, deterministic, actions } = value as Record<string, unknown>;
  // The actions themselves are checked by the host; a malformed one fails where it runs.
  return typeof seed === "string" && typeof deterministic === "boolean" && Array.isArray(actions)
    ? { seed, deterministic, actions }
    : null;
}

const reasonOf = (error: unknown) =>
  (typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error)
  ).slice(0, MAX_SNAPSHOT_REASON_LENGTH);

/**
 * Prepares the replay of the document's snapshot, synchronously, and starts it. Resolves once
 * the outcome is posted (at once when the document has no snapshot); never rejects. A failure
 * to prepare (determinism) is reported as a `snapshotError` outside any action, and the runtime
 * goes on starting.
 */
export async function startSnapshot(
  win: Window,
  post: (body: FrameMessageBody) => void,
): Promise<void> {
  const config = readSnapshotConfig(win.document);
  if (!config) return;
  let prepared: ReturnType<typeof prepareSnapshot> | undefined;
  try {
    // Runs before the first `await`, so still before any page script.
    prepared = prepareSnapshot(
      win,
      // Validated by the host against the schema; unknown action types are skipped and reported.
      { id: config.seed, actions: config.actions } as ReplayedSnapshot,
      { deterministic: config.deterministic, seed: config.seed },
    );
    const { size, repairs, failure } = await prepared.run();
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
  } catch (error) {
    post({ type: "snapshotError", actionIndex: null, reason: reasonOf(error), repairs: [] });
  } finally {
    prepared?.release();
  }
}
