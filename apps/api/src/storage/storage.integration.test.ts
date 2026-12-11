import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { HeadBucketCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { assetStorageKey, ObjectStorage, storageEnvShape } from "@virta/schema/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const env = z.object(storageEnvShape).parse(process.env);
const workspaceId = randomUUID();

const sha256 = (body: Uint8Array | string) => createHash("sha256").update(body).digest("hex");

describe("object storage against Garage", () => {
  const storage = ObjectStorage.fromEnv(env);
  const keys: string[] = [];
  const keyFor = (body: string) => {
    const key = assetStorageKey(workspaceId, sha256(body));
    keys.push(key);
    return key;
  };

  beforeAll(async () => {
    await storage.client
      .send(new HeadBucketCommand({ Bucket: storage.bucket }))
      .catch((error: unknown) => {
        throw new Error(`Bucket ${storage.bucket} is not reachable; run pnpm dev:bootstrap`, {
          cause: error,
        });
      });
  });

  afterAll(async () => {
    for (const key of keys) await storage.delete(key);
    storage.close();
  });

  it("puts, heads, gets and deletes an object", async () => {
    const body = `hello ${randomUUID()}`;
    const key = keyFor(body);
    await storage.put(key, body, "text/plain");

    expect(await storage.head(key)).toEqual({
      size: Buffer.byteLength(body),
      mime: "text/plain",
      sha256: sha256(body),
    });
    const stream = await storage.get(key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream ?? []) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe(body);
    expect(await storage.computeSha256(key)).toBe(sha256(body));

    await storage.delete(key);
    expect(await storage.head(key)).toBeUndefined();
    expect(await storage.get(key)).toBeUndefined();
    expect(await storage.computeSha256(key)).toBeUndefined();
    await expect(storage.delete(key)).resolves.toBeUndefined();
  });

  it("presigns a GET that reads the object", async () => {
    const body = `get ${randomUUID()}`;
    const key = keyFor(body);
    await storage.put(key, body, "text/plain");
    const res = await fetch(await storage.presignGet(key, 60));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(body);
  });

  it("presigns a PUT bound to type, size and hash", async () => {
    const body = `put ${randomUUID()}`;
    const key = keyFor(body);
    const signed = await storage.presignPut(key, "text/plain", Buffer.byteLength(body), {
      sha256: sha256(body),
      ttlSeconds: 60,
    });
    expect(signed).toMatchObject({ method: "PUT", headers: { "content-type": "text/plain" } });

    const put = (data: string, headers = signed.headers, url = signed.url) =>
      fetch(url, { method: "PUT", body: data, headers });

    // Same length, different bytes: the store verifies the signed checksum.
    expect((await put(body.replace("put", "PUT"))).status).toBe(400);
    expect(await storage.head(key)).toBeUndefined();
    // Other length or type, or the checksum stripped from the URL: the signature no longer matches.
    expect((await put(`${body}!`)).status).toBe(403);
    expect((await put(body, { "content-type": "text/html" })).status).toBe(403);
    const stripped = new URL(signed.url);
    stripped.searchParams.delete("x-amz-checksum-sha256");
    expect((await put(body, signed.headers, stripped.toString())).status).toBe(403);
    expect(await storage.head(key)).toBeUndefined();

    expect((await put(body)).status).toBe(200);
    expect(await storage.head(key)).toEqual({
      size: Buffer.byteLength(body),
      mime: "text/plain",
      sha256: sha256(body),
    });
  });

  it("reads the start of an object and copies it with a store-kept checksum", async () => {
    const body = `copy ${randomUUID()}`;
    const from = keyFor(`${body}-staging`);
    const to = keyFor(body);
    await storage.client.send(
      new PutObjectCommand({ Bucket: storage.bucket, Key: from, Body: body }),
    );
    expect((await storage.head(from))?.sha256).toBeUndefined();
    expect((await storage.readStart(from, 4))?.toString()).toBe("copy");
    expect((await storage.readStart(from, 10_000))?.toString()).toBe(body);
    expect(await storage.readStart(keyFor("missing"), 4)).toBeUndefined();

    await storage.copy(from, to, "image/png");
    expect(await storage.head(to)).toEqual({
      size: Buffer.byteLength(body),
      mime: "image/png",
      sha256: sha256(body),
    });
  });

  it("signs URLs for the public endpoint when one is configured", async () => {
    const publicEndpoint = env.S3_ENDPOINT.replace("localhost", "127.0.0.1");
    const split = ObjectStorage.fromEnv({ ...env, S3_PUBLIC_ENDPOINT: publicEndpoint });
    try {
      const body = `public ${randomUUID()}`;
      const key = keyFor(body);
      const signed = await split.presignPut(key, "text/plain", Buffer.byteLength(body));
      expect(new URL(signed.url).origin).toBe(new URL(publicEndpoint).origin);
      const res = await fetch(signed.url, { method: "PUT", body, headers: signed.headers });
      expect(res.status).toBe(200);
      expect((await split.head(key))?.size).toBe(Buffer.byteLength(body));
    } finally {
      split.close();
    }
  });

  it("presigns a PUT without a hash", async () => {
    const body = `plain ${randomUUID()}`;
    const key = keyFor(body);
    const signed = await storage.presignPut(key, "text/plain", Buffer.byteLength(body));
    const res = await fetch(signed.url, { method: "PUT", body, headers: signed.headers });
    expect(res.status).toBe(200);
    expect((await storage.head(key))?.sha256).toBeUndefined();
    expect(await storage.computeSha256(key)).toBe(sha256(body));
  });
});
