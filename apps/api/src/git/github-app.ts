import { ConflictError, ForbiddenError } from "@virta/schema/errors";
import { installationClient, type Permissions } from "@virta/schema/github-app";
import { z } from "zod";
import { codeChallenge } from "../auth/oauth/oauth-provider";
import { apiUrl, type Config } from "../config/config";
import { unseal } from "./crypto";
import type { Redis } from "ioredis";

export const Repo = z
  .string()
  .max(250)
  .regex(/^[\w-]+\/[\w.-]+$/)
  .refine((name) => !name.endsWith("/..") && !name.endsWith("/."));
const Repository = z.object({
  id: z.number().int().positive(),
  full_name: Repo,
  default_branch: z.string(),
  permissions: z.object({ push: z.boolean(), pull: z.boolean().optional() }).optional(),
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
  autoSync: z.boolean().default(false),
  exportProfile: z.enum(["static", "vite", "agent"]),
});
export const SaveSettings = Settings.extend({ confirmRoot: z.boolean().optional() }).refine(
  (value) => value.pathPrefix !== "" || value.confirmRoot === true,
);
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
  const { web, api, request, issue } = installationClient(
    { ...config, GITHUB_APP_ID: id, GITHUB_APP_PRIVATE_KEY: pem },
    fetchFn,
  );
  return {
    key: Buffer.from(key, "hex"),
    previousKey: config.GIT_ENCRYPTION_KEY_PREVIOUS
      ? Buffer.from(config.GIT_ENCRYPTION_KEY_PREVIOUS, "hex")
      : undefined,
    webhook,
    async folderCommit(
      installation: string,
      repo: string,
      sha: string,
      path: string,
      baseline?: string | null,
    ) {
      if (baseline === sha) return null;
      if (!path && !baseline) return sha;
      const { token } = await issue(installation, repo.split("/")[1]!, { contents: "read" });
      // Compare the merge itself before resolving the path-specific baseline.
      if (baseline) {
        const { status } = await request(
          api + "/repos/" + repo + "/compare/" + baseline + "..." + sha + "?per_page=1",
          z.object({ status: z.enum(["ahead", "behind", "identical", "diverged"]) }),
          token,
        );
        if (status !== "ahead") return null;
      }
      if (!path) return sha;
      // Path-filtered history can report the PR parent instead of the merge itself.
      const query = new URLSearchParams({ sha, path, per_page: "1" });
      const [latest] = await request(
        api + "/repos/" + repo + "/commits?" + query.toString(),
        z.array(z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) })),
        token,
      );
      if (!latest) throw new ConflictError("Missing Git folder history");
      return latest.sha;
    },
    web,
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
    async repositories(
      installation: string,
      token: string,
      permissions: Permissions = { contents: "write" },
    ) {
      const repos: z.infer<typeof Repository>[] = [];
      for (let page = 1; page <= 100; page++) {
        const { repositories } = await request(
          api + "/user/installations/" + installation + "/repositories?per_page=100&page=" + page,
          z.object({ repositories: z.array(Repository) }),
          token,
        );
        repos.push(
          ...repositories.filter(
            (repo) =>
              repo.permissions?.push || (permissions.contents === "read" && repo.permissions?.pull),
          ),
        );
        if (repositories.length < 100) break;
      }
      return repos;
    },
    async issue(
      installation: string,
      repo: string,
      token: string,
      permissions: Permissions = { contents: "write" },
    ) {
      const chosen = (await this.repositories(installation, token, permissions)).find(
        (r) => r.full_name === repo,
      );
      if (!chosen) throw new ForbiddenError();
      return issue(installation, chosen.id, permissions);
    },
  };
}
const Grant = z.object({ installation: z.string(), token: z.string() });
export const grantKey = (id: string, user: string) => "git:grant:" + id + ":" + user;

export async function readGrant(
  app: NonNullable<ReturnType<typeof github>>,
  redis: Redis,
  id: string,
  user: string,
) {
  const key = grantKey(id, user);
  const raw = await redis.get(key);
  return raw
    ? Grant.parse(unseal(app.key, key, Buffer.from(raw, "base64"), app.previousKey))
    : null;
}
