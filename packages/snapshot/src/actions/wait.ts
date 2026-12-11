import { describeTarget, resolveTarget } from "../resolve";
import type { ActionOptions } from "../events";
import type { Resolution } from "../resolve";
import type { Target } from "@virta/schema";

export type WaitState = NonNullable<ActionOptions<"wait">["for"]>["state"];

export const DEFAULT_WAIT_TIMEOUT = 5000;
const POLL_MS = 50;

/** Thrown when `wait.for` is not met within the timeout. */
export class WaitTimeoutError extends Error {
  override name = "WaitTimeoutError";
  constructor(
    readonly target: Target,
    readonly state: WaitState,
    readonly timeout: number,
  ) {
    super(`wait: ${describeTarget(target)} not ${state} after ${timeout} ms`);
  }
}

export interface WaitOptions {
  /**
   * Time `wait.for` gives the condition, in ms: page time when the clock is virtual (so a
   * throttled frame waits as long as a foreground one), real time otherwise.
   */
  waitTimeout?: number;
  /** Advances the page's virtual clock when its timers are deterministic. */
  advance?: (ms: number) => Promise<void>;
}

// Taken when the module loads: determinism replaces the page's timers and clock later.
const nativeSetTimeout = globalThis.setTimeout;
const realNow = performance.now.bind(performance);

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => nativeSetTimeout(resolve, ms));
}

/** Lets `ms` pass, in real time and on the page clock when it is virtual. */
async function pass(ms: number, advance: WaitOptions["advance"]): Promise<void> {
  await Promise.all([advance?.(ms), sleep(ms)]);
}

function meets(resolution: Resolution | null, state: WaitState): boolean {
  if (state === "exists") return resolution !== null;
  const visible = resolution?.element.checkVisibility({ visibilityProperty: true }) ?? false;
  return state === "visible" ? visible : !visible;
}

/**
 * Waits `ms`, then until the target is visible, hidden (missing counts as hidden) or exists,
 * checking every 50 ms (of page time when the clock is virtual). Returns the last resolution, for repairs; throws `WaitTimeoutError`
 * when the condition is still unmet after the timeout.
 */
export async function wait(
  doc: Document,
  { ms, for: condition }: ActionOptions<"wait">,
  { waitTimeout = DEFAULT_WAIT_TIMEOUT, advance }: WaitOptions = {},
): Promise<Resolution | null> {
  if (ms) await pass(ms, advance);
  if (!condition) return null;
  const start = realNow();
  let virtualWaited = 0;
  for (;;) {
    const resolution = resolveTarget(doc, condition.target);
    if (meets(resolution, condition.state)) return resolution;
    const remaining = waitTimeout - (advance ? virtualWaited : realNow() - start);
    if (remaining <= 0) throw new WaitTimeoutError(condition.target, condition.state, waitTimeout);
    // The last step stops at the deadline: the condition is never met past it.
    const step = Math.min(POLL_MS, remaining);
    await pass(step, advance);
    virtualWaited += step;
  }
}
