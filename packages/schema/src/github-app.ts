import { sign } from "node:crypto";
import { z } from "zod";
import { ConflictError } from "./errors/index";

export type Permissions = { contents: "read" | "write"; pull_requests?: "write" };
export function installationClient(
  config: {
    GITHUB_APP_ID: string;
    GITHUB_APP_PRIVATE_KEY: string;
    GITHUB_BASE_URL?: string | undefined;
    GITHUB_API_URL?: string | undefined;
  },
  fetchFn: typeof fetch = fetch,
) {
  const { GITHUB_APP_ID: id, GITHUB_APP_PRIVATE_KEY: pem } = config;
  const web = (config.GITHUB_BASE_URL ?? "https://github.com").replace(/\/+$/, "");
  const api = (
    config.GITHUB_API_URL ??
    (web === "https://github.com" ? "https://api.github.com" : web + "/api/v3")
  ).replace(/\/+$/, "");
  async function request<T>(
    url: string,
    schema: z.ZodType<T>,
    token?: string,
    body?: unknown,
    method: "POST" | "PATCH" = "POST",
  ) {
    try {
      const response = await fetchFn(url, {
        method: body ? method : "GET",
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
    web,
    api,
    request,
    async issue(this: void, installation: string, repo: number | string, permissions: Permissions) {
      const scope =
        typeof repo === "number" ? { repository_ids: [repo] } : { repositories: [repo] };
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
        { ...scope, permissions },
      );
    },
  };
}
