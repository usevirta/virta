import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { hashToken, type SessionReader, type SessionRedis } from "../session";
import { projects, shareLinks } from "./projects";
import type { Db } from "./client";

const Grant = z.object({
  linkId: z.uuid(),
  userId: z.uuid(),
  loginKey: z.string().nullable(),
  guestName: z.string().optional(),
});
export const shareKey = (token: string) => "share:" + hashToken(token);

export function shareTtl(expiresAt: Date | null, now = Date.now()) {
  return expiresAt ? Math.min(3600, Math.floor((expiresAt.getTime() - now) / 1000)) : 3600;
}

export async function resolveShare(
  db: Db,
  redis: SessionReader & Pick<SessionRedis, "getex">,
  token: string,
  renew = true,
) {
  if (!/^share:[\w-]{43}$/.test(token)) return null;
  const raw = await redis.get(shareKey(token));
  if (!raw) return null;
  const { linkId, userId, loginKey, guestName } = Grant.parse(JSON.parse(raw));
  if (loginKey && !(await redis.get(loginKey))) return null;
  const [row] = await db
    .select({
      workspaceId: projects.workspaceId,
      projectId: projects.id,
      permission: shareLinks.permission,
      expiresAt: shareLinks.expiresAt,
    })
    .from(shareLinks)
    .innerJoin(projects, eq(projects.id, shareLinks.projectId))
    .where(
      and(eq(shareLinks.id, linkId), isNull(shareLinks.revokedAt), isNull(projects.archivedAt)),
    );
  if (!row) return null;
  const ttl = shareTtl(row.expiresAt);
  if (ttl <= 0 || (renew && (await redis.getex(shareKey(token), "EX", ttl)) !== raw)) return null;
  const role = row.permission === "comment" ? ("guest-comment" as const) : ("guest-view" as const);
  return { ...row, userId, role, guestName };
}
export type ShareGrant = NonNullable<Awaited<ReturnType<typeof resolveShare>>>;
