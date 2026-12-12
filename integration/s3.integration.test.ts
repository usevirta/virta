import {
  DeleteObjectCommand,
  GetObjectCommand,
  GetBucketLifecycleConfigurationCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { beforeAll, describe, expect, it } from "vitest";
import {
  bootstrap,
  configureBucketCors,
  configureThumbnailRetention,
  editorOrigins,
} from "../scripts/dev-bootstrap";
import { loadEnv } from "./env";

const env = loadEnv();
const bucket = env["S3_BUCKET"] ?? "virta-assets";
const client = new S3Client({
  endpoint: env["S3_ENDPOINT"],
  region: env["S3_REGION"],
  forcePathStyle: env["S3_FORCE_PATH_STYLE"] === "true",
  credentials: {
    accessKeyId: env["S3_ACCESS_KEY_ID"] ?? "",
    secretAccessKey: env["S3_SECRET_ACCESS_KEY"] ?? "",
  },
});

describe("garage S3 API", () => {
  beforeAll(async () => {
    bootstrap();
    bootstrap();
    await configureBucketCors(env);
  });

  it("leaves no active thumbnail expiry rule", async () => {
    await configureThumbnailRetention(client, bucket);
    await configureThumbnailRetention(client, bucket);
    const result = await client
      .send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }))
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === "NoSuchLifecycleConfiguration")
          return { Rules: [] };
        throw error;
      });
    expect(
      result.Rules?.some(
        (rule) => rule.ID === "virta-frame-thumbnails" && rule.Status === "Enabled",
      ),
    ).toBeFalsy();
  });

  it("finds the virta-assets bucket", async () => {
    await expect(client.send(new HeadBucketCommand({ Bucket: bucket }))).resolves.toBeDefined();
  });

  it("uploads and reads back an object", async () => {
    const key = `ws/test/${crypto.randomUUID()}`;
    const body = "hello virta";
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body }));
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    expect(await result.Body?.transformToString()).toBe(body);
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  });

  it("allows cross-origin presigned PUTs from the editor origin only", async () => {
    const url = `${env["S3_ENDPOINT"] ?? ""}/${bucket}/ws/test/${crypto.randomUUID()}`;
    const preflight = (origin: string) =>
      fetch(url, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "PUT",
          "access-control-request-headers": "content-type",
        },
      });
    for (const origin of editorOrigins(env)) {
      const res = await preflight(origin);
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(origin);
      expect(res.headers.get("access-control-allow-methods")).toContain("PUT");
      expect(res.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(
        "content-type",
      );
    }
    // A failed preflight (non-2xx) blocks the browser's PUT.
    expect((await preflight("https://evil.example")).ok).toBe(false);
  });
});
