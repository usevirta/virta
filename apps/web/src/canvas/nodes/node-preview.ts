/**
 * Event the selection layer sends to a node element that is not HTML (a whiteboard SVG group)
 * while a move, resize or rotate runs: `detail` is the box to draw, `{ x, y, w, h, rotation }`.
 * Nothing is written to the document until the gesture ends.
 */
export const NODE_PREVIEW_EVENT = "virta:node-preview";

export type NodePreview = { x: number; y: number; w: number; h: number; rotation: number };

/** The boxes of a running selection gesture: where each moving node started and is shown now. */
export type GesturePreview = {
  from: ReadonlyMap<string, NodePreview>;
  to: ReadonlyMap<string, NodePreview>;
};

let current: GesturePreview | null = null;
const listeners = new Set<() => void>();

/**
 * What the selection layer shows during a move, resize or rotate, for drawings that depend on
 * other nodes (a connector follows the nodes its ends are attached to). Null between gestures.
 */
export const gesturePreview = {
  get: (): GesturePreview | null => current,
  set(next: GesturePreview | null) {
    if (next === current) return;
    current = next;
    for (const listener of [...listeners]) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
