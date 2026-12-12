import { z } from "zod";

export const CommentBody = z
  .object({
    nodes: z
      .array(
        z.discriminatedUnion("type", [
          z.strictObject({
            type: z.literal("text"),
            text: z.string().min(1).max(8192),
            marks: z
              .array(z.enum(["bold", "italic", "code"]))
              .max(3)
              .optional(),
            href: z
              .url({ protocol: /^https?$/ })
              .max(2048)
              .optional(),
          }),
          z.strictObject({ type: z.literal("mention"), userId: z.uuid().toLowerCase() }),
          z.strictObject({ type: z.literal("image"), assetId: z.uuid().toLowerCase() }),
        ]),
      )
      .min(1)
      .max(128),
  })
  .refine(
    (body) => body.nodes.some((node) => node.type !== "text" || node.text.trim().length > 0),
    { message: "Empty comment" },
  );
export type CommentBody = z.infer<typeof CommentBody>;
export function mentionedUsers(body: CommentBody): string[] {
  return [...new Set(body.nodes.flatMap((node) => (node.type === "mention" ? [node.userId] : [])))];
}
