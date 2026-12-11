import { useEffect, useSyncExternalStore } from "react";

/*
 * Whether an Inspect tab is showing the selected element. Finding the custom properties its rules
 * use walks every style rule of the page (`ElementInfo.tokens`), so frames ask for them only then.
 */
let viewers = 0;
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of [...listeners]) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const wanted = () => viewers > 0;

/** Marks the tokens of the inspected element as wanted while the calling component is mounted. */
export function useWantInspectTokens(): void {
  useEffect(() => {
    viewers += 1;
    notify();
    return () => {
      viewers -= 1;
      notify();
    };
  }, []);
}

/** True while some Inspect tab wants the tokens of the inspected element. */
export function useInspectTokensWanted(): boolean {
  return useSyncExternalStore(subscribe, wanted, wanted);
}
