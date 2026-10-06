import { resolve } from "node:path";
import {
  DEFAULT_MAX_ASSET_URL_TTL_SECONDS,
  MIN_SIGNING_SECRET_LENGTH,
  SIGNING_KEY_ID_PATTERN,
} from "@virta/schema/signing";
import { z } from "zod";

/** Built runtime bundle when the service runs from the repository (`pnpm dev`). */
const DEFAULT_RUNTIME_BUNDLE_PATH = resolve(
  import.meta.dirname,
  "../../../packages/runtime/dist/index.js",
);

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    RENDER_ORIGIN_PORT: z.coerce.number().int().min(0).max(65535).default(3105),
    DATABASE_URL: z.string().min(1),
    S3_ENDPOINT: z.url(),
    S3_REGION: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_FORCE_PATH_STYLE: z.stringbool().default(false),
    /** Shared with the API, which signs asset URLs. Never logged. */
    RENDER_SIGNING_SECRET: z
      .string()
      .min(MIN_SIGNING_SECRET_LENGTH, `must be at least ${MIN_SIGNING_SECRET_LENGTH} characters`),
    /** Id of the current key; sent in every signed URL so keys can be rotated. */
    RENDER_SIGNING_KEY_ID: z.string().regex(SIGNING_KEY_ID_PATTERN).default("k1"),
    /** Previous key, still accepted while URLs signed with it have not expired. */
    RENDER_SIGNING_PREVIOUS_KEY_ID: optional(z.string().regex(SIGNING_KEY_ID_PATTERN)),
    RENDER_SIGNING_PREVIOUS_SECRET: optional(
      z
        .string()
        .min(MIN_SIGNING_SECRET_LENGTH, `must be at least ${MIN_SIGNING_SECRET_LENGTH} characters`),
    ),
    /** Signed URLs expiring further in the future than this are rejected. */
    RENDER_SIGNING_MAX_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .default(DEFAULT_MAX_ASSET_URL_TTL_SECONDS),
    /** In-memory asset cache budget in bytes; 0 disables the cache. */
    RENDER_CACHE_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(0)
      .default(256 * 1024 * 1024),
    /** Larger objects are streamed from storage on every request instead of being cached. */
    RENDER_CACHE_MAX_ENTRY_BYTES: z.coerce
      .number()
      .int()
      .min(0)
      .default(16 * 1024 * 1024),
    /** Built runtime bundle served at `/runtime/<version>.js`. */
    RUNTIME_BUNDLE_PATH: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(1).default(DEFAULT_RUNTIME_BUNDLE_PATH),
    ),
  })
  .refine(
    (env) =>
      (env.RENDER_SIGNING_PREVIOUS_KEY_ID === undefined) ===
      (env.RENDER_SIGNING_PREVIOUS_SECRET === undefined),
    {
      path: ["RENDER_SIGNING_PREVIOUS_SECRET"],
      message: "must be set together with RENDER_SIGNING_PREVIOUS_KEY_ID",
    },
  )
  .refine((env) => env.RENDER_SIGNING_PREVIOUS_KEY_ID !== env.RENDER_SIGNING_KEY_ID, {
    path: ["RENDER_SIGNING_PREVIOUS_KEY_ID"],
    message: "must differ from RENDER_SIGNING_KEY_ID",
  });

export type Config = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** Parses the environment; error messages name the variables but never echo their values. */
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
