import { runAction } from "./actions/dispatch";
import { installDeterminism } from "./determinism";
import { resetPointer } from "./events";
import { disableTransitions, finishAnimations, settle, waitForPage } from "./settle";
import type { ActionContext, ActionWarning } from "./actions/dispatch";
import type { VirtualClock } from "./determinism";
import type { PageWaitOptions } from "./settle";
import type { Snapshot } from "@virta/schema";

export interface Size {
  width: number;
  height: number;
}

export interface RunOptions extends Omit<ActionContext, "advance">, PageWaitOptions {
  /** The clock of `installDeterminism`, when the page is deterministic. */
  clock?: VirtualClock;
  /** Size reported at the end; defaults to the scroll size of the document element. */
  measure?: (doc: Document) => Size;
}

export interface RunResult {
  size: Size;
  /** Targets found through a fallback on an element with its own vid (`Snapshot.repair`). */
  repairs: { actionIndex: number; proposedVid: string }[];
  warnings: (ActionWarning & { actionIndex: number })[];
  /** The action the replay stopped at; the page keeps the state reached before it. */
  failure?: { actionIndex: number; reason: string };
}

function scrollSize(doc: Document): Size {
  const root = doc.documentElement;
  return { width: root.scrollWidth, height: root.scrollHeight };
}

/**
 * Replays a snapshot in a document (05 · Execution): waits for the page to load and settle,
 * disables transitions, resets the virtual pointer and runs the actions in order, settling after
 * each one (a `wait` is its own settling). The first failing action stops the replay. Then every
 * animation is finished, transitions come back and the final size is measured.
 */
export async function runSnapshot(
  doc: Document,
  snapshot: Pick<Snapshot, "actions">,
  {
    clock,
    loadTimeout,
    idleTimeout,
    fontsTimeout,
    measure = scrollSize,
    ...context
  }: RunOptions = {},
): Promise<RunResult> {
  await waitForPage(doc, { loadTimeout, idleTimeout, fontsTimeout });
  await settle(doc, clock);
  const enableTransitions = disableTransitions(doc);
  resetPointer(doc);

  const result: Omit<RunResult, "size"> = { repairs: [], warnings: [] };
  for (const [actionIndex, action] of snapshot.actions.entries()) {
    try {
      const report = await runAction(doc, action, { ...context, advance: clock?.advance });
      for (const proposedVid of report.repairs) result.repairs.push({ actionIndex, proposedVid });
      for (const warning of report.warnings) result.warnings.push({ ...warning, actionIndex });
    } catch (error) {
      result.failure = {
        actionIndex,
        // Errors may come from the page's realm, where `instanceof Error` fails.
        reason:
          typeof error === "object" && error !== null && "message" in error
            ? String(error.message)
            : String(error),
      };
      break;
    }
    if (action.t !== "wait") await settle(doc, clock);
  }

  finishAnimations(doc);
  enableTransitions();
  return { ...result, size: measure(doc) };
}

export interface PrepareOptions {
  /** `Page.deterministic`. */
  deterministic: boolean;
  /** Seed of the page randomness; defaults to the snapshot id. */
  seed?: number | string;
  /** Start time of the page clock; defaults to `DEFAULT_EPOCH`. */
  epoch?: number;
}

export interface PreparedSnapshot {
  /** Replays the snapshot in the window's document, on its virtual clock when deterministic. */
  run: (options?: Omit<RunOptions, "clock">) => Promise<RunResult>;
  /** Puts the window back on real time; nothing to do when the page is not deterministic. */
  release: () => void;
}

/**
 * Entry point of a snapshot replay, called at document start before any page script: installs
 * determinism when the page asks for it (`Page.deterministic`), seeded by the snapshot, and
 * returns the replay to run once the page has loaded.
 */
export function prepareSnapshot(
  win: Window,
  snapshot: Pick<Snapshot, "id" | "actions">,
  { deterministic, seed = snapshot.id, epoch }: PrepareOptions,
): PreparedSnapshot {
  const determinism = deterministic ? installDeterminism(win, { seed, epoch }) : null;
  return {
    run: (options = {}) =>
      runSnapshot(win.document, snapshot, { ...options, clock: determinism?.clock }),
    release: () => determinism?.release(),
  };
}
