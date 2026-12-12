import { assetRefKey, type AssetReference } from "@virta/render";
import { assetAliases, assets, libraries, projectLibraryLinks, type Db } from "@virta/schema/db";
import { signAssetUrl, type SigningKey } from "@virta/schema/signing";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

/** Only assets readable by every viewer of this project can appear in its shared image. */
export async function thumbnailAssets(
  db: Db,
  projectId: string,
  workspaceId: string,
  refs: AssetReference[],
  origin: string,
  key: SigningKey,
) {
  const names = refs.flatMap((ref) => (ref.kind === "alias" ? [ref.alias] : []));
  const aliases = new Map(
    (names.length
      ? await db
          .select()
          .from(assetAliases)
          .where(and(eq(assetAliases.projectId, projectId), inArray(assetAliases.alias, names)))
      : []
    ).map((row) => [row.alias, row.assetId]),
  );
  const idOf = (ref: AssetReference) =>
    ref.kind === "alias" ? aliases.get(ref.alias) : ref.id.toLowerCase();
  const ids = refs.map(idOf).filter((id): id is string => z.uuid().safeParse(id).success);
  const rows = ids.length
    ? await db
        .select({
          id: assets.id,
          hash: assets.sha256,
          project: assets.projectId,
          libraryProject: libraries.projectId,
          linked: projectLibraryLinks.libraryId,
        })
        .from(assets)
        .leftJoin(libraries, eq(assets.libraryId, libraries.id))
        .leftJoin(
          projectLibraryLinks,
          and(
            eq(projectLibraryLinks.projectId, projectId),
            eq(projectLibraryLinks.libraryId, assets.libraryId),
          ),
        )
        .where(
          and(
            inArray(assets.id, ids),
            eq(assets.workspaceId, workspaceId),
            eq(assets.status, "ready"),
          ),
        )
    : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const signed = new Map<string, string>();
  const versions: [string, string, string][] = [];
  for (const ref of refs) {
    const row = byId.get(idOf(ref) ?? "");
    if (
      !row ||
      (ref.kind !== "alias" &&
        row.project !== projectId &&
        row.libraryProject !== projectId &&
        !(row.libraryProject === null && row.linked))
    )
      continue;
    signed.set(
      assetRefKey(ref),
      signAssetUrl({ baseUrl: origin, workspaceId, assetId: row.id, key, ttlSeconds: 120 }),
    );
    versions.push([assetRefKey(ref), row.id, row.hash]);
  }
  return { signed, versions };
}
