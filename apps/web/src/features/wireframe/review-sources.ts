import * as Y from "yjs";
import type { SubdocPool } from "../../collab/subdoc-pool";

/** A detached page can change again without another update to the root document. */
export function reviewSources(pool: SubdocPool, sources: readonly string[]) {
  const checks = sources.map((id) => {
    const handle = pool.acquire(id);
    let initial: { doc: Y.Doc; snapshot: Y.Snapshot } | undefined;
    const synced = () => {
      const state = handle.connection.getSnapshot();
      return (
        state.status === "synced" &&
        state.openable &&
        !state.denied &&
        !state.failure &&
        !state.rejected
      );
    };
    function capture() {
      if (!initial && synced()) initial = { doc: handle.doc, snapshot: Y.snapshot(handle.doc) };
    }
    const stop = handle.connection.subscribe(capture);
    capture();
    return {
      current: () =>
        synced() &&
        initial?.doc === handle.doc &&
        Y.equalSnapshots(initial.snapshot, Y.snapshot(handle.doc)),
      release: () => {
        stop();
        handle.release();
      },
    };
  });
  return {
    current: () => checks.every((check) => check.current()),
    release: () => checks.forEach((check) => check.release()),
  };
}
