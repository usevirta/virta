import { GetObjectCommand, NoSuchKey, S3Client } from "@aws-sdk/client-s3";
import { assets, type Db } from "@virta/schema/db";
import { eq } from "drizzle-orm";
import type { Config } from "./config";
import type { Readable } from "node:stream";

/** What the asset route needs to know about an asset row. */
export type AssetRecord = {
  workspaceId: string;
  mime: string;
  sha256: string;
  size: number;
  storageKey: string;
  /** Only `ready` assets are served; SVGs are `pending` until sanitized. */
  status: "pending" | "ready" | "rejected";
};

export type AssetLookup = (assetId: string) => Promise<AssetRecord | undefined>;

export type StoredObject = { body: Readable; contentLength: number | undefined };

/** Object storage read access; resolves to undefined when the key does not exist. */
export type ObjectStore = { get(key: string): Promise<StoredObject | undefined> };

export function createDbAssetLookup(db: Db): AssetLookup {
  return async (assetId) => {
    const [row] = await db
      .select({
        workspaceId: assets.workspaceId,
        mime: assets.mime,
        sha256: assets.sha256,
        size: assets.size,
        storageKey: assets.storageKey,
        status: assets.status,
      })
      .from(assets)
      .where(eq(assets.id, assetId))
      .limit(1);
    return row;
  };
}

export function createS3Client(config: Config): S3Client {
  return new S3Client({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: config.S3_ACCESS_KEY_ID,
      secretAccessKey: config.S3_SECRET_ACCESS_KEY,
    },
  });
}

export function createS3ObjectStore(client: S3Client, bucket: string): ObjectStore {
  return {
    async get(key) {
      try {
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (!result.Body) return undefined;
        return { body: result.Body as Readable, contentLength: result.ContentLength };
      } catch (error) {
        if (error instanceof NoSuchKey) return undefined;
        throw error;
      }
    },
  };
}
