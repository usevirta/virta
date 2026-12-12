import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  GetBucketLifecycleConfigurationCommand,
  PutBucketLifecycleConfigurationCommand,
  PutBucketCorsCommand,
  S3Client,
  type LifecycleRule,
} from "@aws-sdk/client-s3";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const ANSI = new RegExp(String.raw`\u001b\[[0-9;]*m`, "g");

export interface BootstrapConfig {
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  zone: string;
  capacity: string;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): BootstrapConfig {
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Missing environment variable ${name} (see .env.example)`);
    return value;
  };
  return {
    bucket: need("S3_BUCKET"),
    accessKeyId: need("S3_ACCESS_KEY_ID"),
    secretAccessKey: need("S3_SECRET_ACCESS_KEY"),
    zone: env["GARAGE_ZONE"] ?? "dc1",
    capacity: env["GARAGE_CAPACITY"] ?? "1G",
  };
}

interface GarageResult {
  ok: boolean;
  output: string;
}

function garage(...args: string[]): GarageResult {
  const result = spawnSync("docker", ["compose", "exec", "-T", "garage", "/garage", ...args], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}`.replace(ANSI, "") };
}

function mustGarage(...args: string[]): string {
  const result = garage(...args);
  if (!result.ok) throw new Error(`garage ${args.join(" ")} failed:\n${result.output}`);
  return result.output;
}

function waitForGarage(attempts = 30): string {
  for (let i = 0; i < attempts; i++) {
    const status = garage("status");
    if (status.ok) return status.output;
    spawnSync("sleep", ["1"]);
  }
  throw new Error("Garage is not reachable. Run `docker compose up -d` first.");
}

function ensureLayout(config: BootstrapConfig, status: string): void {
  if (!status.includes("NO ROLE ASSIGNED")) return;
  const nodeId = /^([0-9a-f]{16})\s/m.exec(status)?.[1];
  if (!nodeId) throw new Error(`Cannot find the Garage node id in:\n${status}`);
  mustGarage("layout", "assign", "-z", config.zone, "-c", config.capacity, nodeId);
  const version = /layout version:\s*(\d+)/i.exec(mustGarage("layout", "show"))?.[1] ?? "0";
  mustGarage("layout", "apply", "--version", String(Number(version) + 1));
}

export function bootstrap(config: BootstrapConfig = configFromEnv()): void {
  ensureLayout(config, waitForGarage());
  if (!garage("key", "info", config.accessKeyId).ok) {
    mustGarage(
      "key",
      "import",
      "--yes",
      "-n",
      "virta-dev",
      config.accessKeyId,
      config.secretAccessKey,
    );
  }
  if (!garage("bucket", "info", config.bucket).ok) {
    mustGarage("bucket", "create", config.bucket);
  }
  mustGarage(
    "bucket",
    "allow",
    "--read",
    "--write",
    "--owner",
    config.bucket,
    "--key",
    config.accessKeyId,
  );
}

/** Browser origins of the editor: the host-run web app and the compose single-origin proxy. */
export function editorOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const origins = [
    env["WEB_URL"] ?? "http://localhost:5180",
    `http://localhost:${env["PROXY_HOST_PORT"] ?? "8180"}`,
  ].map((url) => new URL(url).origin);
  return [...new Set(origins)];
}

function bucketClient(env: NodeJS.ProcessEnv) {
  const config = configFromEnv(env);
  const client = new S3Client({
    endpoint: env["S3_ENDPOINT"],
    region: env["S3_REGION"],
    forcePathStyle: env["S3_FORCE_PATH_STYLE"] === "true",
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
  return { client, bucket: config.bucket };
}

/**
 * Lets the editor upload assets straight to the bucket with presigned PUTs (09 · Storage). Only
 * the headers a presigned upload carries are allowed.
 */
export async function configureBucketCors(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { client, bucket } = bucketClient(env);
  try {
    await client.send(
      new PutBucketCorsCommand({
        Bucket: bucket,
        CORSConfiguration: {
          // One rule per origin: Garage answers with the whole origin list of the matching rule,
          // and browsers accept a single origin only.
          CORSRules: editorOrigins(env).map((origin) => ({
            AllowedOrigins: [origin],
            AllowedMethods: ["PUT", "GET", "HEAD"],
            AllowedHeaders: ["content-type"],
            ExposeHeaders: ["etag"],
            MaxAgeSeconds: 3600,
          })),
        },
      }),
    );
  } finally {
    client.destroy();
  }
}

/** Retire the legacy expiry rule. The worker now checks database references. */
export async function configureThumbnailRetention(client: S3Client, bucket: string) {
  let rules: LifecycleRule[];
  try {
    const current = await client.send(
      new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }),
    );
    rules = current.Rules ?? [];
  } catch (error) {
    if (!(error instanceof Error && error.name === "NoSuchLifecycleConfiguration")) throw error;
    rules = [];
  }
  const id = "virta-frame-thumbnails";
  if (!rules.some((rule) => rule.ID === id && rule.Status === "Enabled")) return;
  await client.send(
    new PutBucketLifecycleConfigurationCommand({
      Bucket: bucket,
      LifecycleConfiguration: {
        Rules: rules.map((rule) => (rule.ID === id ? { ...rule, Status: "Disabled" } : rule)),
      },
    }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const envFile = resolve(root, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  bootstrap();
  await configureBucketCors();
  const { client, bucket } = bucketClient(process.env);
  try {
    await configureThumbnailRetention(client, bucket);
  } finally {
    client.destroy();
  }
  process.stdout.write(`Garage ready: bucket ${process.env["S3_BUCKET"] ?? ""}\n`);
}
