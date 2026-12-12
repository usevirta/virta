import { and, desc, eq, sql } from "drizzle-orm";
import { users } from "./identity";
import { projectVersions as versions } from "./versions";
import type { Db } from "./client";

export type VersionQuery = {
  limit: number;
  kind?: "named" | "auto" | undefined;
  cursor?: { time: string; id: string } | undefined;
};

export async function listProjectVersions(
  db: Db,
  projectId: string,
  { kind, limit, cursor }: VersionQuery,
) {
  const rows = await db
    .select({
      id: versions.id,
      kind: versions.kind,
      name: versions.name,
      description: versions.description,
      author: users.name,
      createdAt: versions.createdAt,
      time: sql<string>`to_char(${versions.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(versions)
    .leftJoin(users, eq(users.id, versions.createdBy))
    .where(
      and(
        eq(versions.projectId, projectId),
        kind && eq(versions.kind, kind),
        cursor &&
          sql`(${versions.createdAt},${versions.id}) < (${cursor.time}::timestamptz,${cursor.id}::uuid)`,
      ),
    )
    .orderBy(desc(versions.createdAt), desc(versions.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? last.time + "~" + last.id : null };
}
