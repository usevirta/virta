/**
 * Event the selection layer sends to a node element that is not HTML (a whiteboard SVG group)
 * while a move, resize or rotate runs: `detail` is the box to draw, `{ x, y, w, h, rotation }`.
 * Nothing is written to the document until the gesture ends.
 */
export const NODE_PREVIEW_EVENT = "virta:node-preview";

export type NodePreview = { x: number; y: number; w: number; h: number; rotation: number };
