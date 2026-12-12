import { z } from "zod";
import { FlowId, NodeId, Vid } from "./ids";

export const FlowTrigger = z.enum(["click", "hover", "press", "submit", "keydown", "after-delay"]);
export type FlowTrigger = z.infer<typeof FlowTrigger>;

export const FlowTarget = z.union([
  z.object({ frameId: NodeId }),
  z.object({ action: z.enum(["back", "close-overlay", "url"]), url: z.string().optional() }),
]);
export type FlowTarget = z.infer<typeof FlowTarget>;

export const Flow = z.object({
  id: FlowId,
  from: z.object({ frameId: NodeId, vid: Vid }),
  trigger: FlowTrigger,
  triggerParams: z
    .object({ key: z.string().optional(), delayMs: z.number().nonnegative().optional() })
    .optional(),
  to: FlowTarget,
  presentation: z.enum(["navigate", "overlay", "swap"]),
  overlayPosition: z.enum(["center", "bottom", "right"]).optional(),
  closeOnOutsideClick: z.boolean().optional(),
  animation: z.enum([
    "instant",
    "dissolve",
    "slide-left",
    "slide-right",
    "slide-up",
    "push",
    "smart",
  ]),
  durationMs: z.number().nonnegative(),
  easing: z.string(),
  wireframeConnectorId: NodeId.optional(),
});
export type Flow = z.infer<typeof Flow>;
