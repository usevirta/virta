/**
 * The interface between the runtime and the snapshot engine (05 · Snapshot, M6-08). The engine
 * (replay, `forceState` rules and the recorder) is a second bundle the render origin serves next to
 * the runtime, so frames that neither replay nor record a snapshot never load it. The host composes
 * it before the runtime, as a classic blocking script: it only publishes itself on the window,
 * where the runtime takes it synchronously at start, before any page script runs.
 *
 * Type-only for the runtime: importing values from here would put the engine into its bundle.
 */
import type { createRecorder } from "./recorder";
import type { prepareSnapshot, refreshPseudoRules } from "@virta/snapshot";

/** Window property holding the engine (`Symbol.for`, so both bundles name the same one). */
export const SNAPSHOT_ENGINE_KEY = "virta.snapshotEngine";

export interface SnapshotEngine {
  prepareSnapshot: typeof prepareSnapshot;
  refreshPseudoRules: typeof refreshPseudoRules;
  createRecorder: typeof createRecorder;
}
