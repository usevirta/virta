import { createHash } from "node:crypto";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import { sha256Base64ToHex, sha256HexToBase64 } from "./keys";
import type { Readable } from "node:stream";

/**
 * Environment variables of the object storage, shared by every service that talks to it. Garage
 * in development; S3, R2 or any S3-compatible store is a matter of configuration only (09).
 */
export const storageEnvShape = {
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  /**
   * Endpoint browsers reach the store at, used only to sign presigned URLs (the signature covers
   * the host, so it cannot be rewritten afterwards). Defaults to S3_ENDPOINT; set it when the
   * services reach the store at an internal address (e.g. `http://garage:3900` in compose).
   */
  S3_PUBLIC_ENDPOINT: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.url().optional(),
  ),
};

export type StorageEnv = z.infer<z.ZodObject<typeof storageEnvShape>>;

/** Default lifetime of presigned URLs: 15 minutes. */
export const DEFAULT_PRESIGN_TTL_SECONDS = 15 * 60;

export type PresignedPut = {
  url: string;
  method: "PUT";
  /** Headers the uploader must send unchanged; they are part of the signature. */
  headers: Record<string, string>;
  expiresAt: string;
};

export type ObjectInfo = {
  size: number;
  mime: string | undefined;
  /**
   * Hex SHA-256 the store verified when the object was written (`x-amz-checksum-sha256`);
   * undefined when the object was written without one or the store does not keep checksums.
   */
  sha256: string | undefined;
};

export type PresignPutOptions = {
  /** Sign for a service on the storage network. */
  internal?: boolean;
  /**
   * Hex SHA-256 the body must have. It is signed into the URL as `x-amz-checksum-sha256`, so a
   * store that verifies checksums (Garage, S3) rejects any other body.
   */
  sha256?: string;
  ttlSeconds?: number;
};

export function createS3Client(env: StorageEnv, endpoint = env.S3_ENDPOINT): S3Client {
  return new S3Client({
    endpoint,
    region: env.S3_REGION,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    // Checksums are added explicitly where wanted; automatic CRC32 checksums would be signed into
    // presigned URLs and refuse every browser upload.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

function isNotFound(error: unknown): boolean {
  if (error instanceof NoSuchKey || error instanceof NotFound) return true;
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;
}

/** Thin wrapper over one bucket of an S3-compatible store. Used by the API and the worker. */
export class ObjectStorage {
  /**
   * @param presignClient signs URLs handed to browsers; the same as `client` unless browsers reach
   * the store at another address.
   */
  constructor(
    readonly client: S3Client,
    readonly bucket: string,
    private readonly presignClient: S3Client = client,
  ) {}

  static fromEnv(env: StorageEnv): ObjectStorage {
    const client = createS3Client(env);
    const presign =
      env.S3_PUBLIC_ENDPOINT === undefined || env.S3_PUBLIC_ENDPOINT === env.S3_ENDPOINT
        ? client
        : createS3Client(env, env.S3_PUBLIC_ENDPOINT);
    return new ObjectStorage(client, env.S3_BUCKET, presign);
  }

  /** URL for a browser PUT of exactly `size` bytes of type `mime` (and hash, when given). */
  async presignPut(
    key: string,
    mime: string,
    size: number,
    options: PresignPutOptions = {},
  ): Promise<PresignedPut> {
    const ttl = options.ttlSeconds ?? DEFAULT_PRESIGN_TTL_SECONDS;
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: mime,
      ContentLength: size,
      ...(options.sha256 === undefined
        ? {}
        : { ChecksumSHA256: sha256HexToBase64(options.sha256) }),
    });
    const url = await getSignedUrl(options.internal ? this.client : this.presignClient, command, {
      expiresIn: ttl,
      signableHeaders: new Set(["content-type", "content-length"]),
    });
    return {
      url,
      method: "PUT",
      headers: { "content-type": mime },
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    };
  }

  async presignGet(key: string, ttlSeconds = DEFAULT_PRESIGN_TTL_SECONDS): Promise<string> {
    return getSignedUrl(
      this.presignClient,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      {
        expiresIn: ttlSeconds,
      },
    );
  }

  /** Object metadata, or undefined when the key does not exist. */
  async head(key: string): Promise<ObjectInfo | undefined> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key, ChecksumMode: "ENABLED" }),
      );
      return {
        size: result.ContentLength ?? 0,
        mime: result.ContentType,
        sha256:
          result.ChecksumSHA256 === undefined
            ? undefined
            : sha256Base64ToHex(result.ChecksumSHA256),
      };
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  /** Object body as a stream, or undefined when the key does not exist. */
  async get(key: string): Promise<Readable | undefined> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return result.Body as Readable | undefined;
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  /** The first `length` bytes of an object (fewer when it is shorter); undefined when missing. */
  async readStart(key: string, length: number): Promise<Buffer | undefined> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=0-${length - 1}` }),
      );
      if (!result.Body) return undefined;
      return Buffer.from(await result.Body.transformToByteArray());
    } catch (error) {
      if (isNotFound(error)) return undefined;
      // An empty object has no satisfiable range.
      if ((error as { name?: string }).name === "InvalidRange") return Buffer.alloc(0);
      throw error;
    }
  }

  /**
   * Server-side copy, with a new content type; the store computes and keeps the copy's SHA-256.
   */
  async copy(fromKey: string, toKey: string, mime: string): Promise<void> {
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        Key: toKey,
        CopySource: `${this.bucket}/${fromKey.split("/").map(encodeURIComponent).join("/")}`,
        ContentType: mime,
        MetadataDirective: "REPLACE",
        ChecksumAlgorithm: "SHA256",
      }),
    );
  }

  /** Writes an object; its SHA-256 is sent along so the store verifies and keeps it. */
  async put(key: string, body: Uint8Array | string, mime: string): Promise<void> {
    const bytes = typeof body === "string" ? Buffer.from(body) : body;
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
        ContentType: mime,
        ChecksumSHA256: createHash("sha256").update(bytes).digest("base64"),
      }),
    );
  }

  /** Deletes an object; deleting a missing key is not an error. */
  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /** Hex SHA-256 of the stored bytes, read by streaming; undefined when the key does not exist. */
  async computeSha256(key: string): Promise<string | undefined> {
    const body = await this.get(key);
    if (!body) return undefined;
    const hash = createHash("sha256");
    for await (const chunk of body) hash.update(chunk as Uint8Array);
    return hash.digest("hex");
  }

  close(): void {
    this.client.destroy();
    if (this.presignClient !== this.client) this.presignClient.destroy();
  }
}
