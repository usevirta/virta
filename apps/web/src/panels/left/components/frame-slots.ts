import { useCallback, useSyncExternalStore } from "react";

/*
 * Live thumbnails of the components panel (M5-06): each live thumbnail is a sandboxed iframe
 * running the runtime with the component sources open, so only cards on screen get one, and at
 * most a few at once. Cards ask for a slot when they scroll into view and give it back when they
 * leave; cards past the cap wait, in the order they asked, and show a placeholder meanwhile.
 *
 * A request may carry a priority (the library page asks with a higher one for sections inside
 * the viewport than for those only near it): a waiting request takes the slot of a live one of
 * lower priority, and a freed slot goes to the highest priority waiting, first come first.
 */

/** Live thumbnail frames at once in the components panel. */
export const MAX_LIVE_FRAMES = 8;

export type FrameSlots = {
  request: (id: string, priority?: number) => void;
  release: (id: string) => void;
  isLive: (id: string) => boolean;
  subscribe: (listener: () => void) => () => void;
};

type Holder = { priority: number; order: number };

export function createFrameSlots(max = MAX_LIVE_FRAMES): FrameSlots {
  const live = new Map<string, Holder>();
  const waiting = new Map<string, Holder>();
  const listeners = new Set<() => void>();
  let order = 0;
  // Notifications of a burst (every observer of a scroll, every card released at once) go out
  // as one, in a task of their own: each subscriber's render would otherwise chain into the
  // previous one and React stops a long chain of synchronous updates as an endless loop.
  let pending = false;
  const emit = () => {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      for (const listener of listeners) listener();
    }, 0);
  };
  // First by priority, then by when they asked.
  const before = (a: Holder, b: Holder) => b.priority - a.priority || a.order - b.order;
  const best = (from: Map<string, Holder>) => [...from].sort(([, a], [, b]) => before(a, b))[0];
  const worst = (from: Map<string, Holder>) => [...from].sort(([, a], [, b]) => before(b, a))[0];
  /** Fills free slots, then swaps live holders for waiting ones of higher priority. */
  const settle = () => {
    let changed = false;
    for (;;) {
      const next = best(waiting);
      if (!next) break;
      if (live.size < max) {
        waiting.delete(next[0]);
        live.set(next[0], next[1]);
        changed = true;
        continue;
      }
      const last = worst(live);
      if (!last || last[1].priority >= next[1].priority) break;
      live.delete(last[0]);
      waiting.set(last[0], last[1]);
      waiting.delete(next[0]);
      live.set(next[0], next[1]);
      changed = true;
    }
    return changed;
  };
  return {
    request(id, priority = 0) {
      const held = live.get(id) ?? waiting.get(id);
      if (held) {
        if (held.priority === priority) return;
        held.priority = priority;
      } else {
        waiting.set(id, { priority, order: order++ });
      }
      if (settle()) emit();
    },
    release(id) {
      waiting.delete(id);
      if (!live.delete(id)) return;
      settle();
      emit();
    },
    isLive: (id) => live.has(id),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

type SlotOptions = {
  /** How far around the root a card counts as near, as an observer `rootMargin`. */
  margin?: string;
  /**
   * The scrolling element the cards sit in; null while it is not mounted yet. Without it the
   * document viewport is the root.
   */
  root?: Element | null;
  /** Cards inside the root ask before (and take slots from) cards only within the margin. */
  viewportFirst?: boolean;
};

/**
 * Whether the element given to `observe` shows a live frame: only while it is on screen (or
 * within `margin` of it) and holds one of `slots`.
 */
export function useFrameSlot(id: string, slots: FrameSlots, options: SlotOptions = {}) {
  const { margin = "120px 0px", root, viewportFirst = false } = options;
  // Observing starts and stops in the ref itself (React runs the returned cleanup on detach or
  // when the options change), so mounting a card never sets state during the commit.
  const observe = useCallback(
    (element: HTMLElement | null) => {
      if (!element || root === null) return;
      let near = false;
      let inside = false;
      const update = () => {
        if (inside) slots.request(id, 1);
        else if (near) slots.request(id, 0);
        else slots.release(id);
      };
      const watch = (rootMargin: string, set: (value: boolean) => void) => {
        const observer = new IntersectionObserver(
          (entries) => {
            set(entries.some((entry) => entry.isIntersecting));
            update();
          },
          { root: root ?? null, rootMargin },
        );
        observer.observe(element);
        return observer;
      };
      const observers = [
        watch(margin, (value) => {
          near = value;
        }),
        ...(viewportFirst
          ? [
              watch("0px", (value) => {
                inside = value;
              }),
            ]
          : []),
      ];
      return () => {
        for (const observer of observers) observer.disconnect();
        slots.release(id);
      };
    },
    [id, slots, margin, root, viewportFirst],
  );
  const on = useSyncExternalStore(slots.subscribe, () => slots.isLive(id));
  return { observe, on };
}
