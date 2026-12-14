import { smtpEnvShape } from "@virta/schema/mail";
import { SIGNING_KEY_ID_PATTERN, MIN_SIGNING_SECRET_LENGTH } from "@virta/schema/signing";
import { storageEnvShape } from "@virta/schema/storage";
import { z } from "zod";

/** Disabling HTTPS embeds still permits local blob and data frames on opted-in pages. */
export const renderExternalFrames = z
  .string()
  .optional()
  .transform((value) => value !== "false");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  RENDER_ORIGIN_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:3105"),
  RENDER_EXTERNAL_FRAMES: renderExternalFrames,
  RENDER_SIGNING_KEY_ID: z.string().regex(SIGNING_KEY_ID_PATTERN).default("k1"),
  RENDER_SIGNING_SECRET: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(MIN_SIGNING_SECRET_LENGTH).optional(),
  ),
  VIRTA_DEV_SIGNING_KEY: z.preprocess((v) => (v === "" ? undefined : v), z.stringbool().optional()),
  WORKER_PORT: z.coerce.number().int().min(0).max(65535).default(3104),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /** Jobs processed in parallel per queue. */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(4),
  /** Graceful shutdown waits this long for active jobs, then abandons them (they are retried). */
  WORKER_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1).default(30_000),
  /** Largest SVG the sanitizer processes; bigger ones are rejected. */
  SVG_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .default(4 * 1024 * 1024),
  /**
   * Memory the image variant jobs may use together: sizes their concurrency, and lowers the pixel
   * limits below so that one job fits.
   */
  WORKER_IMAGE_MEMORY_MB: z.coerce.number().int().min(64).default(2048),
  /** Largest frame rendered, in pixels; bigger images get no variants. */
  IMAGE_MAX_PIXELS: z.coerce.number().int().min(1).default(50_000_000),
  /** Most frames of an animated image rendered. */
  IMAGE_MAX_FRAMES: z.coerce.number().int().min(1).default(300),
  /** Largest image rendered counting all its frames, in pixels. */
  IMAGE_MAX_TOTAL_PIXELS: z.coerce.number().int().min(1).default(100_000_000),
  WEB_URL: z.url({ protocol: /^https?$/ }),
  GITHUB_APP_ID: z
    .string()
    .regex(/^[1-9]\d*$/)
    .optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().trim().min(1).optional(),
  GITHUB_API_URL: z.url({ protocol: /^https?$/ }).optional(),
  GITHUB_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  ...smtpEnvShape,
  ...storageEnvShape,
  EXPORT_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
  EXPORT_PUBLIC_BASE_URL: z.url({ protocol: /^https$/ }).optional(),
});

export type Config = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = EnvSchema.safeParse(env);
  if (result.success) return result.data;
  const lines = result.error.issues.map((issue) => {
    const name = issue.path.join(".");
    const missing = env[name] === undefined || env[name] === "";
    return `  ${name}: ${missing ? "is required but not set" : issue.message}`;
  });
  throw new ConfigError(`Invalid environment configuration:\n${lines.join("\n")}`);
}
