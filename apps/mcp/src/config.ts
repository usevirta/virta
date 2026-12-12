import { DEFAULT_REDIS_KEY_PREFIX } from "@virta/schema/doc-flush";
import { z } from "zod";
import { trustedProxies } from "./client-address";

const EnvSchema = z.object({
  MCP_PORT: z.coerce.number().int().min(0).max(65535).default(3103),
  DATABASE_URL: z.string().min(1),
  REDIS_KEY_PREFIX: z.string().min(1).default(DEFAULT_REDIS_KEY_PREFIX),
  REDIS_URL: z.string().min(1),
  /** Public base URL of this server; `{MCP_URL}/mcp` is the OAuth protected resource. */
  MCP_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:3103"),
  /** The authorization server (the API): OAuth issuer advertised to clients. */
  API_URL: z.url({ protocol: /^https?$/ }),
  /**
   * API base for agent uploads. Defaults to API_URL. With either URL the API signs
   * upload PUTs against S3_ENDPOINT, which must be reachable from this MCP server.
   */
  MCP_INTERNAL_API_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** Collab server that agent sessions connect to. */
  MCP_COLLAB_URL: z.url({ protocol: /^wss?$/ }).default("ws://localhost:3102"),
  /**
   * Agent-only collab credential (the collab server's COLLAB_AGENT_TOKEN), sent with an agent
   * session's id and secret; it never grants service access. Empty disables agent sessions:
   * tools that work in a project then fail.
   */
  COLLAB_AGENT_TOKEN: z
    .string()
    .optional()
    .transform((value) => (value ? value : undefined))
    .pipe(z.string().min(32).optional()),
  /** An agent session without calls for this long ends and releases its locks. */
  MCP_SESSION_IDLE_MS: z.coerce.number().int().positive().default(300_000),
  /** Hostnames accepted in `Host` and `Origin` (DNS rebinding protection), comma separated. */
  MCP_ALLOWED_HOSTS: z
    .string()
    .default("localhost,127.0.0.1,[::1]")
    .transform((value) =>
      value
        .split(",")
        .map((host) => host.trim())
        .filter(Boolean),
    ),
  /**
   * Reverse proxies in front of the server (IP addresses or CIDR ranges, comma separated). The
   * client address for the token failure budget is read from `X-Forwarded-For` through them
   * only; any other hop is never trusted. Empty: the connection's address.
   */
  MCP_TRUSTED_PROXIES: z
    .string()
    .default("")
    .transform((value, ctx) => {
      const entries = value
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
      try {
        return trustedProxies(entries);
      } catch (error) {
        ctx.addIssue({ code: "custom", message: (error as Error).message });
        return z.NEVER;
      }
    }),
});

export type McpConfig = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined> = process.env): McpConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new ConfigError(`Invalid MCP server configuration: ${problems}`);
  }
  return parsed.data;
}
