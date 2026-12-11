/*
 * Live thumbnails of the components panel (M5-06): each live thumbnail is a sandboxed iframe
 * running the runtime with the component sources open, so only cards on screen get one, and at
 * most a few at once. Cards ask for a slot when they scroll into view and give it back when they
 * leave; cards past the cap wait, in the order they asked, and show a placeholder meanwhile.
 */

/** Live thumbnail frames at once in the components panel. */
export const MAX_LIVE_FRAMES = 8;

export type FrameSlots = {
  request: (id: string) => void;
  release: (id: string) => void;
  isLive: (id: string) => boolean;
  subscribe: (listener: () => void) => () => void;
};

export function createFrameSlots(max = MAX_LIVE_FRAMES): FrameSlots {
  const live = new Set<string>();
  const waiting: string[] = [];
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    request(id) {
      if (live.has(id) || waiting.includes(id)) return;
      if (live.size < max) {
        live.add(id);
        emit();
      } else {
        waiting.push(id);
      }
    },
    release(id) {
      const queued = waiting.indexOf(id);
      if (queued !== -1) waiting.splice(queued, 1);
      if (!live.delete(id)) return;
      const next = waiting.shift();
      if (next !== undefined) live.add(next);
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
