import { z } from "zod";

export const CONFIG = Symbol("CONFIG");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3101),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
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
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.stringbool().default(false),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  SMTP_FROM: z.string().min(1),
  /** Secure cookie flag; only disable for plain-http local development. */
  SESSION_COOKIE_SECURE: z.stringbool().default(true),
  /** Sliding session lifetime: every authenticated request extends it by this amount. */
  SESSION_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .default(30 * 24 * 60 * 60),
  /** Hard maximum session age in seconds, regardless of activity. */
  SESSION_ABSOLUTE_TTL: z.coerce
    .number()
    .int()
    .min(60)
    .default(90 * 24 * 60 * 60),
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
