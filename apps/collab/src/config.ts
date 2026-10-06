import {
  DEFAULT_SESSION_ABSOLUTE_TTL_SECONDS,
  DEFAULT_SESSION_TTL_SECONDS,
} from "@virta/schema/session";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  COLLAB_PORT: z.coerce.number().int().min(0).max(65535).default(3102),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /** Browser WebSocket upgrades are accepted only from this origin (cross-site hijacking defence). */
  WEB_URL: z.url({ protocol: /^https?$/ }),
  /** Must match the API: it selects the session cookie name. */
  SESSION_COOKIE_SECURE: z.stringbool().default(true),
  /** Must match the API: sliding session lifetime, extended on every connection. */
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).default(DEFAULT_SESSION_TTL_SECONDS),
  /** Must match the API: hard maximum session age. */
  SESSION_ABSOLUTE_TTL: z.coerce
    .number()
    .int()
    .min(60)
    .default(DEFAULT_SESSION_ABSOLUTE_TTL_SECONDS),
  /**
   * Shared secret for internal services (worker, MCP server) connecting without a user session.
   * Sent as the provider token. Unset or empty disables service connections.
   */
  COLLAB_SERVICE_TOKEN: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(32, "must be at least 32 characters").optional(),
  ),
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
