import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { beforeAll, describe, expect, it } from "vitest";
import { bootstrap } from "../scripts/dev-bootstrap";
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
  beforeAll(() => {
    bootstrap();
    bootstrap();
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
});
