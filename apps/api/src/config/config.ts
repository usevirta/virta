import { DEFAULT_REDIS_KEY_PREFIX } from "@virta/schema/doc-flush";
import { DEFAULT_LOCK_TTL_SECONDS } from "@virta/schema/locks";
import { smtpEnvShape } from "@virta/schema/mail";
import {
  DEFAULT_SESSION_ABSOLUTE_TTL_SECONDS,
  DEFAULT_SESSION_TTL_SECONDS,
} from "@virta/schema/session";
import {
  DEFAULT_MAX_ASSET_URL_TTL_SECONDS,
  DEVELOPMENT_SIGNING_SECRET,
  MIN_SIGNING_SECRET_LENGTH,
  SIGNING_KEY_ID_PATTERN,
  signingKeyIssues,
} from "@virta/schema/signing";
import { storageEnvShape } from "@virta/schema/storage";
import { z } from "zod";

export const CONFIG = Symbol("CONFIG");

/** An optional secret where an empty value (`NAME=` in an env file) counts as not set. */
/** Compose passes unset variables as empty strings: treat them as unset so defaults apply. */
const emptyAsUnset = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optionalSecret = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

/** OAuth client credential pairs: a provider is enabled only when both halves are set. */
const OAUTH_CREDENTIAL_PAIRS = [
  ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"],
] as const;

const gitKey = z
  .string()
  .regex(/^[a-f0-9]{64}$/i)
  .optional();

export const OidcEndpoint = z.url({ protocol: /^https$/ }).refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && !value.includes("#");
}, "must be an HTTPS URL without credentials or fragment");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3101),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /**
   * Namespace of the live document flush channels and keys; must match the collab server.
   * Deployments sharing a Redis server use different values (pub/sub spans every logical database).
   */
  REDIS_KEY_PREFIX: z.string().min(1).default(DEFAULT_REDIS_KEY_PREFIX),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** Express "trust proxy" setting: "true", "false", a hop count, or a list of trusted addresses. */
  TRUST_PROXY: z
    .string()
    .default("false")
    .transform((value) =>
      value === "true"
        ? true
        : value === "false"
          ? false
          : /^\d+$/.test(value)
            ? Number(value)
            : value,
    ),
  WEB_URL: z.url({ protocol: /^https?$/ }),
  API_URL: z.url({ protocol: /^https?$/ }),
  /**
   * Base URL of the MCP server; its `/mcp` endpoint is the only resource OAuth tokens are issued
   * for (audience binding).
   */
  MCP_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:3103"),
  ...smtpEnvShape,
  /** Secure cookie flag; only disable for plain-http local development. */
  SESSION_COOKIE_SECURE: z.stringbool().default(true),
  /** Sliding session lifetime: every authenticated request extends it by this amount. */
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).default(DEFAULT_SESSION_TTL_SECONDS),
  /** Hard maximum session age in seconds, regardless of activity. */
  SESSION_ABSOLUTE_TTL: z.coerce
    .number()
    .int()
    .min(60)
    .default(DEFAULT_SESSION_ABSOLUTE_TTL_SECONDS),
  MAGIC_LINK_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .default(15 * 60),
  MAGIC_LINK_RATE_WINDOW_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .default(15 * 60),
  MAGIC_LINK_EMAIL_LIMIT: z.coerce.number().int().min(1).default(5),
  MAGIC_LINK_IP_LIMIT: z.coerce.number().int().min(1).default(20),
  /** Invitations one user may send per INVITE_RATE_WINDOW_SECONDS, across all workspaces. */
  INVITE_USER_LIMIT: z.coerce.number().int().min(1).default(50),
  /** Invitations one workspace may send per INVITE_RATE_WINDOW_SECONDS, whoever sends them. */
  INVITE_WORKSPACE_LIMIT: z.coerce.number().int().min(1).default(100),
  INVITE_RATE_WINDOW_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .default(60 * 60),
  /** Lock lifetime without a heartbeat. */
  LOCK_TTL_SECONDS: z.coerce.number().min(0.1).default(DEFAULT_LOCK_TTL_SECONDS),
  /** How often expired locks are detected and announced on the lock event channel. */
  LOCK_SWEEP_INTERVAL_MS: z.coerce.number().int().min(50).default(1000),
  /**
   * How long an operation copying a live document (page duplicate) waits for the collab servers
   * to persist its buffered updates before failing with a retryable error.
   */
  COLLAB_FLUSH_TIMEOUT_MS: z.coerce.number().int().min(1).default(3000),
  AUTH_MAGIC_LINK: z.preprocess(
    emptyAsUnset,
    z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
  ),
  OIDC_ISSUER: z.preprocess(
    (value) => (value === "" ? undefined : value),
    OidcEndpoint.max(1024)
      .refine((value) => !value.includes("?"), "issuer must not include a query")
      .optional(),
  ),
  OIDC_CLIENT_ID: optionalSecret,
  OIDC_CLIENT_SECRET: optionalSecret,
  OIDC_DISPLAY_NAME: z.preprocess(emptyAsUnset, z.string().trim().min(1).max(64).default("SSO")),
  OIDC_SCOPES: z.preprocess(
    emptyAsUnset,
    z
      .string()
      .trim()
      .transform((value) => value.split(/\s+/).join(" "))
      .refine((value) => value.split(" ").includes("openid"), "must include openid")
      .default("openid email profile"),
  ),
  OIDC_ALLOWED_DOMAINS: z
    .string()
    .default("")
    .transform((value) =>
      value.trim() ? value.split(",").map((domain) => domain.trim().toLowerCase()) : [],
    )
    .pipe(z.array(z.hostname())),
  GOOGLE_CLIENT_ID: optionalSecret,
  GOOGLE_CLIENT_SECRET: optionalSecret,
  GITHUB_APP_ID: z
    .string()
    .regex(/^[1-9]\d*$/)
    .optional(),
  GITHUB_APP_SLUG: z
    .string()
    .regex(/^[\w-]+$/)
    .optional(),
  GITHUB_APP_CLIENT_ID: optionalSecret,
  GITHUB_APP_CLIENT_SECRET: optionalSecret,
  GITHUB_APP_PRIVATE_KEY: optionalSecret,
  GITHUB_APP_WEBHOOK_SECRET: optionalSecret,
  GIT_ENCRYPTION_KEY: gitKey,
  GIT_ENCRYPTION_KEY_PREVIOUS: gitKey,
  GITHUB_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  GITHUB_API_URL: z.url({ protocol: /^https?$/ }).optional(),
  GITHUB_CLIENT_ID: optionalSecret,
  GITHUB_CLIENT_SECRET: optionalSecret,
  /** Lifetime of a pending OAuth sign-in (state and PKCE verifier) in seconds. */
  OAUTH_STATE_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .default(10 * 60),
  /** OAuth sign-ins a single IP may start per OAUTH_RATE_WINDOW_SECONDS. */
  OAUTH_START_IP_LIMIT: z.coerce.number().int().min(1).default(30),
  OAUTH_RATE_WINDOW_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .default(15 * 60),
  ...storageEnvShape,
  EXPORT_PUBLIC_BASE_URL: z.url({ protocol: /^https$/ }).optional(),
  /**
   * Largest accepted upload per asset kind, in bytes. The spec sets no limits (09); these
   * defaults are deliberately conservative.
   */
  ASSET_MAX_BYTES_IMAGE: z.coerce
    .number()
    .int()
    .min(1)
    .default(20 * 1024 * 1024),
  ASSET_MAX_BYTES_FONT: z.coerce
    .number()
    .int()
    .min(1)
    .default(10 * 1024 * 1024),
  ASSET_MAX_BYTES_ICON: z.coerce
    .number()
    .int()
    .min(1)
    .default(1024 * 1024),
  ASSET_MAX_BYTES_VIDEO: z.coerce
    .number()
    .int()
    .min(1)
    .default(100 * 1024 * 1024),
  ASSET_MAX_BYTES_FILE: z.coerce
    .number()
    .int()
    .min(1)
    .default(20 * 1024 * 1024),
  ASSET_MAX_BYTES_SCRIPT: z.coerce
    .number()
    .int()
    .min(1)
    .default(5 * 1024 * 1024),
  ASSET_MAX_BYTES_STYLE: z.coerce
    .number()
    .int()
    .min(1)
    .default(5 * 1024 * 1024),
  /** How long a scan of a project's asset usages is served without checking for changes. */
  ASSET_USAGES_FRESH_MS: z.coerce.number().int().min(0).default(3_000),
  /** How often asset jobs a crash or queue outage left undispatched are sent again (0: never). */
  ASSET_OUTBOX_SWEEP_INTERVAL_MS: z.coerce.number().int().min(0).default(30_000),
  /** Lifetime of a presigned upload URL. */
  ASSET_UPLOAD_URL_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(7 * 24 * 60 * 60)
    .default(15 * 60),
  /**
   * Public base URL of the render origin that serves signed asset URLs (09 · Storage). Required in
   * production; the local render origin otherwise.
   */
  RENDER_ORIGIN_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.url({ protocol: /^https?$/ }).optional(),
  ),
  /**
   * Key asset URLs are signed with, shared with the render origin. Required unless
   * `VIRTA_DEV_SIGNING_KEY` opts a local deployment into the published development secret.
   */
  RENDER_SIGNING_SECRET: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string()
      .min(MIN_SIGNING_SECRET_LENGTH, `must be at least ${MIN_SIGNING_SECRET_LENGTH} characters`)
      .optional(),
  ),
  RENDER_SIGNING_KEY_ID: z.string().regex(SIGNING_KEY_ID_PATTERN).default("k1"),
  /** Local development only: sign with the published development key (refused in production). */
  VIRTA_DEV_SIGNING_KEY: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.stringbool().optional(),
  ),
  /**
   * Lifetime of a signed asset URL. Expiries are rounded up to the next hour so that repeated
   * signing returns the same URL and caches keep working, hence the hour of margin below the
   * render origin's maximum.
   */
  ASSET_URL_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(DEFAULT_MAX_ASSET_URL_TTL_SECONDS - 60 * 60)
    .default(24 * 60 * 60),
});

const DEVELOPMENT_RENDER_ORIGIN_URL = "http://localhost:3105";

const ConfigSchema = EnvSchema.superRefine((env, ctx) => {
  if (env.NODE_ENV === "production" && env.RENDER_ORIGIN_URL === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["RENDER_ORIGIN_URL"],
      message: "must be set in production",
    });
  }
  const signing = signingKeyIssues({
    production: env.NODE_ENV === "production",
    devKey: env.VIRTA_DEV_SIGNING_KEY === true,
    secrets: [["RENDER_SIGNING_SECRET", env.RENDER_SIGNING_SECRET]],
  });
  for (const { path, message } of signing) ctx.addIssue({ code: "custom", path: [path], message });
  const oidc = ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"] as const;
  if (oidc.some((key) => env[key] !== undefined)) {
    for (const key of oidc) {
      if (!env[key]) ctx.addIssue({ code: "custom", path: [key], message: "is required for OIDC" });
    }
  }
  if (!env.AUTH_MAGIC_LINK && !env.OIDC_ISSUER && !env.GOOGLE_CLIENT_ID && !env.GITHUB_CLIENT_ID) {
    ctx.addIssue({
      code: "custom",
      path: ["AUTH_MAGIC_LINK"],
      message: "configure a sign-in provider before disabling email links",
    });
  }
  for (const [id, secret] of OAUTH_CREDENTIAL_PAIRS) {
    if ((env[id] === undefined) !== (env[secret] === undefined)) {
      const missing = env[id] === undefined ? id : secret;
      ctx.addIssue({
        code: "custom",
        path: [missing],
        message: `must be set together with ${missing === id ? secret : id}`,
      });
    }
  }
});

export type Config = Omit<
  z.infer<typeof EnvSchema>,
  "RENDER_ORIGIN_URL" | "RENDER_SIGNING_SECRET"
> & { RENDER_ORIGIN_URL: string; RENDER_SIGNING_SECRET: string };

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = ConfigSchema.safeParse(env);
  if (result.success) {
    const { RENDER_ORIGIN_URL, RENDER_SIGNING_SECRET, ...config } = result.data;
    return {
      ...config,
      RENDER_ORIGIN_URL: RENDER_ORIGIN_URL ?? DEVELOPMENT_RENDER_ORIGIN_URL,
      RENDER_SIGNING_SECRET: RENDER_SIGNING_SECRET ?? DEVELOPMENT_SIGNING_SECRET,
    };
  }
  const lines = result.error.issues.map((issue) => {
    const name = issue.path.join(".");
    const missing = issue.code !== "custom" && (env[name] === undefined || env[name] === "");
    return `  ${name}: ${missing ? "is required but not set" : issue.message}`;
  });
  throw new ConfigError(`Invalid environment configuration:\n${lines.join("\n")}`);
}

/**
 * Absolute URL of an API route. API_URL may carry a path prefix (e.g. `https://host/api` behind
 * the single-origin reverse proxy), so routes are resolved below it rather than from the host root.
 */
export function apiUrl(config: Pick<Config, "API_URL">, path: string): URL {
  const base = config.API_URL.endsWith("/") ? config.API_URL : `${config.API_URL}/`;
  return new URL(path.replace(/^\/+/, ""), base);
}
