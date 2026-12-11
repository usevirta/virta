/**
 * Entry of the snapshot engine bundle (`dist/snapshot.js`, see `engine-api.ts`): publishes the
 * replay engine, the `forceState` rule refresh and the recorder on the window, once and read-only,
 * for the runtime to take at start.
 */
import { prepareSnapshot, refreshPseudoRules } from "@virta/snapshot";
import { SNAPSHOT_ENGINE_KEY } from "./engine-api";
import { createRecorder } from "./recorder";
import type { SnapshotEngine } from "./engine-api";

const key = Symbol.for(SNAPSHOT_ENGINE_KEY);
if (!Object.prototype.hasOwnProperty.call(window, key)) {
  const engine: SnapshotEngine = Object.freeze({
    prepareSnapshot,
    refreshPseudoRules,
    createRecorder,
  });
  Object.defineProperty(window, key, { value: engine });
}
