import { sign } from "node:crypto";
import { ConflictError, ForbiddenError } from "@virta/schema/errors";
import { z } from "zod";
import { codeChallenge } from "../auth/oauth/oauth-provider";
import { apiUrl, type Config } from "../config/config";

export const Repo = z
  .string()
  .max(250)
  .regex(/^[\w-]+\/[\w.-]+$/)
  .refine((name) => !name.endsWith("/..") && !name.endsWith("/."));
const Repository = z.object({
  id: z.number().int().positive(),
  full_name: Repo,
  default_branch: z.string(),
  permissions: z.object({ push: z.boolean() }).optional(),
});
export const Settings = z.object({
  repo: Repo,
  branch: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[\w][\w./-]*$/)
    .refine(
      (value) =>
        !value.includes("..") &&
        !value.endsWith(".") &&
        value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock")),
    ),
  pathPrefix: z
    .string()
    .max(512)
    .transform((value) => value.replace(/\/$/, ""))
    .refine((value) => !value || value.split("/").every((part) => /^[\w-][\w.-]*$/.test(part))),
  exportProfile: z.enum(["static", "vite", "agent"]),
});
type GitConfig = Pick<
  Config,
  | "API_URL"
  | "GITHUB_APP_ID"
  | "GITHUB_APP_SLUG"
  | "GITHUB_APP_CLIENT_ID"
  | "GITHUB_APP_CLIENT_SECRET"
  | "GITHUB_APP_PRIVATE_KEY"
  | "GITHUB_APP_WEBHOOK_SECRET"
  | "GIT_ENCRYPTION_KEY"
  | "GIT_ENCRYPTION_KEY_PREVIOUS"
  | "GITHUB_BASE_URL"
  | "GITHUB_API_URL"
>;
export function github(config: GitConfig, fetchFn: typeof fetch = fetch) {
  const {
    GITHUB_APP_ID: id,
    GITHUB_APP_SLUG: slug,
    GITHUB_APP_CLIENT_ID: clientId,
    GITHUB_APP_CLIENT_SECRET: secret,
    GITHUB_APP_PRIVATE_KEY: pem,
    GITHUB_APP_WEBHOOK_SECRET: webhook,
    GIT_ENCRYPTION_KEY: key,
  } = config;
  if (!id || !slug || !clientId || !secret || !pem || !webhook || !key) return null;
  const web = (config.GITHUB_BASE_URL ?? "https://github.com").replace(/\/+$/, "");
  const api = (
    config.GITHUB_API_URL ??
    (web === "https://github.com" ? "https://api.github.com" : web + "/api/v3")
  ).replace(/\/+$/, "");
  async function request<T>(url: string, schema: z.ZodType<T>, token?: string, body?: unknown) {
    try {
      const response = await fetchFn(url, {
        method: body ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: body ? JSON.stringify(body) : null,
      });
      if (!response.ok) throw new Error();
      return schema.parse(await response.json());
    } catch {
      throw new ConflictError("GitHub request failed", { reason: "github_unavailable" });
    }
  }
  return {
    key: Buffer.from(key, "hex"),
    previousKey: config.GIT_ENCRYPTION_KEY_PREVIOUS
      ? Buffer.from(config.GIT_ENCRYPTION_KEY_PREVIOUS, "hex")
      : undefined,
    webhook,
    install: (state: string) =>
      web + "/apps/" + slug + "/installations/new?state=" + encodeURIComponent(state),
    oauth(state: string, verifier: string) {
      const query = new URLSearchParams({
        client_id: clientId,
        state,
        redirect_uri: apiUrl(config, "/git/github/callback").href,
        code_challenge: codeChallenge(verifier),
        code_challenge_method: "S256",
      });
      return web + "/login/oauth/authorize?" + query.toString();
    },
    async authorize(code: string, verifier: string) {
      const result = await request(
        web + "/login/oauth/access_token",
        z.object({ access_token: z.string().min(1) }),
        undefined,
        {
          client_id: clientId,
          client_secret: secret,
          code,
          code_verifier: verifier,
          redirect_uri: apiUrl(config, "/git/github/callback").href,
        },
      );
      return result.access_token;
    },
    async repositories(installation: string, token: string) {
      const repos: z.infer<typeof Repository>[] = [];
      for (let page = 1; page <= 100; page++) {
        const { repositories } = await request(
          api + "/user/installations/" + installation + "/repositories?per_page=100&page=" + page,
          z.object({ repositories: z.array(Repository) }),
          token,
        );
        repos.push(...repositories.filter((repo) => repo.permissions?.push));
        if (repositories.length < 100) break;
      }
      return repos;
    },
    async issue(installation: string, repo: string, token: string) {
      const chosen = (await this.repositories(installation, token)).find(
        (r) => r.full_name === repo,
      );
      if (!chosen) throw new ForbiddenError();
      const now = Math.floor(Date.now() / 1000);
      const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString("base64url");
      const unsigned =
        encode({ alg: "RS256", typ: "JWT" }) +
        "." +
        encode({ iat: now - 60, exp: now + 540, iss: id });
      const jwt =
        unsigned +
        "." +
        sign("RSA-SHA256", Buffer.from(unsigned), pem.replaceAll("\\n", "\n")).toString(
          "base64url",
        );
      return request(
        api + "/app/installations/" + installation + "/access_tokens",
        z.object({ token: z.string().min(1), expires_at: z.iso.datetime() }),
        jwt,
        { repository_ids: [chosen.id], permissions: { contents: "write" } },
      );
    },
  };
}
