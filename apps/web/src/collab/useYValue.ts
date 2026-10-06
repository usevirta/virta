import { useMemo, useSyncExternalStore } from "react";

/** Anything Yjs lets you observe deeply: every shared type, and a typed accessor's `.y`. */
export type YObservable = {
  observeDeep(handler: () => void): void;
  unobserveDeep(handler: () => void): void;
};

type YValueStore<S> = {
  subscribe: (onChange: () => void) => () => void;
  read: (select: () => S, isEqual: (a: S, b: S) => boolean) => S;
};

/** Observes one shared type and remembers the last accepted value, so unchanged reads keep their identity. */
function createYValueStore<S>(target: YObservable): YValueStore<S> {
  let accepted: { value: S } | null = null;
  return {
    subscribe: (onChange) => {
      target.observeDeep(onChange);
      return () => {
        target.unobserveDeep(onChange);
      };
    },
    read: (select, isEqual) => {
      const next = select();
      if (accepted !== null && isEqual(accepted.value, next)) return accepted.value;
      accepted = { value: next };
      return next;
    },
  };
}

const NO_SUBSCRIPTION = () => () => undefined;
const NOTHING = () => undefined;

/**
 * Subscribes to a shared type and returns `select()` of it. The component re-renders only when
 * the selected value changes according to `isEqual` (`Object.is` by default), not on every Yjs
 * event: pick the smallest type that contains what `select` reads, and pass a structural
 * `isEqual` when `select` builds a fresh object or array. A `null` target returns undefined.
 */
export function useYValue<S>(
  target: YObservable | null,
  select: () => S,
  isEqual: (a: S, b: S) => boolean = Object.is,
): S | undefined {
  const store = useMemo(() => (target === null ? null : createYValueStore<S>(target)), [target]);
  const getSnapshot = store === null ? NOTHING : () => store.read(select, isEqual);
  return useSyncExternalStore(store?.subscribe ?? NO_SUBSCRIPTION, getSnapshot, getSnapshot);
}
