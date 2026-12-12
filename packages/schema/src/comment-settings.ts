import { z } from "zod";

export const CommentSettings = z.strictObject({
  mentionApp: z.boolean(),
  mentionEmail: z.boolean(),
  replyApp: z.boolean(),
  replyEmail: z.boolean(),
  digest: z.enum(["off", "daily", "hourly"]),
  hour: z.union([z.literal(7), z.literal(8), z.literal(9), z.literal(12), z.literal(18)]),
});
export type CommentSettings = z.infer<typeof CommentSettings>;
export const defaultCommentSettings: CommentSettings = {
  mentionApp: true,
  mentionEmail: true,
  replyApp: true,
  replyEmail: true,
  digest: "daily",
  hour: 8,
};
export const CommentSettingsPatch = CommentSettings.partial().refine(
  (value) => Object.keys(value).length > 0,
);
export type CommentSettingsPatch = z.infer<typeof CommentSettingsPatch>;
export function nextDigest(settings: CommentSettings, after: Date): Date | null {
  if (settings.digest === "off") return null;
  const next = new Date(after);
  next.setUTCMinutes(0, 0, 0);
  if (settings.digest === "hourly") next.setUTCHours(next.getUTCHours() + 1);
  else {
    next.setUTCHours(settings.hour);
    if (next <= after) next.setUTCDate(next.getUTCDate() + 1);
  }
  return next;
}
