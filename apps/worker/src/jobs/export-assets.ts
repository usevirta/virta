import { createHash } from "node:crypto";
import { assetAliases, assets, libraries, projectLibraryLinks, type Db } from "@virta/schema/db";
import { ConflictError } from "@virta/schema/errors";
import { assetStorageKey, type ObjectStorage } from "@virta/schema/storage";
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import type { AssetCatalog } from "@virta/export";

export async function exportCatalog(
  db: Db,
  storage: Pick<ObjectStorage, "get">,
  projectId: string,
  workspaceId: string,
): Promise<AssetCatalog> {
  const rows = await db
    .select({
      id: assets.id,
      sha256: assets.sha256,
      size: assets.size,
      name: assets.name,
      mime: assets.mime,
      alias: assetAliases.alias,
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
    .leftJoin(
      assetAliases,
      and(eq(assetAliases.projectId, projectId), eq(assetAliases.assetId, assets.id)),
    )
    .where(
      and(
        eq(assets.workspaceId, workspaceId),
        eq(assets.status, "ready"),
        or(
          eq(assets.projectId, projectId),
          eq(libraries.projectId, projectId),
          and(isNull(libraries.projectId), isNotNull(projectLibraryLinks.libraryId)),
          isNotNull(assetAliases.alias),
        ),
      ),
    );
  const aliases = new Map<string, string>();
  let remaining = 256 * 1024 * 1024;
  async function read(hash: string, size: number) {
    if (size > remaining) throw new ConflictError("Export assets too large");
    remaining -= size;
    const stream = await storage.get(assetStorageKey(workspaceId, hash));
    if (!stream) throw new ConflictError("Missing export asset");
    const bytes = Buffer.alloc(size);
    let offset = 0;
    for await (const chunk of stream) {
      if (!Buffer.isBuffer(chunk) || offset + chunk.length > size)
        throw new ConflictError("Invalid export asset");
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== size || createHash("sha256").update(bytes).digest("hex") !== hash)
      throw new ConflictError("Mismatched export asset");
    return bytes;
  }
  const catalog = new Map(
    rows.map(({ id, alias, name, mime, sha256, size }) => {
      if (alias) aliases.set(alias, id);
      let loaded: Promise<Buffer> | undefined;
      return [id, { name, mime, sha256, load: () => (loaded ??= read(sha256, size)) }] as const;
    }),
  );
  return { assets: catalog, aliases };
}
