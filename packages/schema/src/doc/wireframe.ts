import { z } from "zod";

export const WireframeBlock = z.enum([
  "heading",
  "paragraph",
  "text",
  "icon",
  "image",
  "avatar",
  "video",
  "chart",
  "map",
  "button",
  "input",
  "search",
  "select",
  "checkbox",
  "radio",
  "toggle",
  "card",
  "list",
  "table",
  "badge",
  "divider",
  "nav",
  "sidebar",
  "footer",
  "hero",
  "tabs",
  "breadcrumb",
  "pagination",
  "modal",
]);
export type WireframeBlock = z.infer<typeof WireframeBlock>;

export const WireframeLayout = z.object({
  kind: z.enum(["row", "column", "grid", "stack"]),
  columns: z.number().int().positive().optional(),
  gap: z.number().nonnegative().optional(),
  padding: z.number().nonnegative().optional(),
  align: z.enum(["start", "center", "end", "stretch"]).optional(),
  justify: z.enum(["start", "center", "end", "between"]).optional(),
});
export type WireframeLayout = z.infer<typeof WireframeLayout>;

/** Minimal placeholder: the full WireframeMeta schema replaces this one. */
export const WireframeMeta = z.looseObject({});
export type WireframeMeta = z.infer<typeof WireframeMeta>;
