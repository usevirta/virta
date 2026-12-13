import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext } from "@playwright/test";

/** The `playwright` test fixture. */
type Playwright = { request: { newContext: () => Promise<APIRequestContext> } };
import { magicLinkFor } from "./mail";
import { API_URL, connectWithSecret, type Agent, type ToolResult } from "./mcp";

export * from "./mcp";

export const ALL_SCOPES = [
  "read",
  "write",
  "comment",
  "lock",
  "wireframe",
  "projects",
  "guests",
  "shareLinks",
  "members",
  "overrides",
  "library",
  "libraryPublish",
  "export",
  "git",
] as const;

export type Role = "admin" | "editor" | "viewer";

/** A user of the test workspace: a signed-in API context (setup only) and a live MCP client. */
export type Actor = {
  key: string;
  email: string;
  userId: string;
  name: string;
  /** The signed-in session, used for setup that has no MCP counterpart. */
  http: APIRequestContext;
  mcp: McpCaller;
  secret: string;
};

/** What a denied call looked like: refused before dispatch (HTTP) or by the tool itself. */
export type Denial =
  | { via: "http"; status: number; message: string }
  | { via: "tool"; code: string; message: string; payload: Record<string, unknown> };

const RETRY_DEADLINE_MS = 90_000;

/**
 * Typed access to one credential. Calls retry only when the server refused them for the rate
 * limit (nothing ran), waiting as long as the server asks, up to a deadline.
 */
export class McpCaller {
  constructor(
    readonly client: Agent,
    readonly label: string,
  ) {}

  /** Raw call with rate limit retries. HTTP level refusals reject. */
  async raw(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const deadline = Date.now() + RETRY_DEADLINE_MS;
    for (;;) {
      const result = (await this.client.callTool({ name, arguments: args })) as ToolResult;
      const payload = result.structuredContent as { code?: string; retryAfterSeconds?: number };
      if (!(result.isError && payload?.code === "rate_limited") || Date.now() > deadline)
        return result;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(Math.max(payload.retryAfterSeconds ?? 1, 1), 30) * 1000),
      );
    }
  }

  async call<T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = await this.raw(name, args);
    expect(
      result.isError ?? false,
      `${this.label} ${name}: ${JSON.stringify(result.structuredContent ?? result.content)}`,
    ).toBe(false);
    return result.structuredContent as T;
  }

  /** A call that must fail inside the tool: returns the structured error payload. */
  async fail(name: string, args: Record<string, unknown>) {
    const result = await this.raw(name, args);
    expect(result.isError, `${this.label} ${name} should fail`).toBe(true);
    return result.structuredContent as { code: string; message: string } & Record<string, unknown>;
  }

  /** A call that must be denied, before dispatch or by the tool. */
  async denied(name: string, args: Record<string, unknown>): Promise<Denial> {
    try {
      const result = await this.raw(name, args);
      expect(result.isError, `${this.label} ${name} should be denied`).toBe(true);
      const payload = result.structuredContent as { code: string; message: string };
      expect(payload.code, `${this.label} ${name}`).toBe("forbidden");
      return { via: "tool", code: payload.code, message: payload.message, payload };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Refusals before dispatch reach the client as transport errors: 403 asks for another
      // scope, 401 for a credential the server no longer accepts.
      if (/Insufficient scope|\b403\b/i.test(message)) return { via: "http", status: 403, message };
      if (/\b401\b|unauthori[sz]ed|invalid_token|invalid or expired/i.test(message))
        return { via: "http", status: 401, message };
      throw error;
    }
  }

  /** Polls a read until `until` accepts its result, with a deadline. */
  async eventually<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
    until: (value: T) => boolean,
    timeout = 45_000,
  ): Promise<T> {
    let value!: T;
    await expect
      .poll(
        async () => {
          const result = await this.raw(name, args);
          const code = (result.structuredContent as { code?: string } | undefined)?.code;
          if (result.isError && code !== "not_found" && code !== "conflict") {
            throw new Error(`${name}: ${JSON.stringify(result.structuredContent)}`);
          }
          if (result.isError) return false;
          value = result.structuredContent as T;
          return until(value);
        },
        { message: `${this.label} ${name} reaches the expected state`, timeout },
      )
      .toBe(true);
    return value;
  }

  /**
   * Renders and snapshot replays read the persisted document, a moment after the last write: retry
   * a call while the target is not there yet. Any other failure is final.
   */
  async persisted<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
    timeout = 45_000,
  ): Promise<T> {
    let result!: ToolResult;
    await expect
      .poll(
        async () => {
          result = await this.raw(name, args);
          const code = (result.structuredContent as { code?: string } | undefined)?.code;
          if (result.isError && code !== "not_found") {
            throw new Error(
              `${name}: ${JSON.stringify(result.structuredContent ?? result.content)}`,
            );
          }
          return result.isError ?? false;
        },
        { message: `${this.label} ${name} sees the persisted project`, timeout },
      )
      .toBe(false);
    return result.structuredContent as T;
  }

  /** Like `persisted`, but returns the whole result (images included). */
  async persistedRaw(name: string, args: Record<string, unknown>, timeout = 45_000) {
    let result!: ToolResult;
    await expect
      .poll(
        async () => {
          result = await this.raw(name, args);
          const code = (result.structuredContent as { code?: string } | undefined)?.code;
          if (result.isError && code !== "not_found") {
            throw new Error(
              `${name}: ${JSON.stringify(result.structuredContent ?? result.content)}`,
            );
          }
          return result.isError ?? false;
        },
        { message: `${this.label} ${name} sees the persisted project`, timeout },
      )
      .toBe(false);
    return result;
  }

  close() {
    return this.client.close();
  }
}

/** Signs a user in without a browser: the sign-in email's link sets the session cookie. */
export async function signInApi(
  playwright: Playwright,
  email: string,
  { request = false }: { request?: boolean } = {},
) {
  const http = await playwright.request.newContext();
  if (request) {
    const response = await http.post(`${API_URL}/auth/magic-link`, { data: { email } });
    expect(response.status()).toBe(202);
  }
  const verified = await http.get(await magicLinkFor(http, email), { maxRedirects: 0 });
  expect(verified.status()).toBe(303);
  return http;
}

export async function issueSecret(
  http: APIRequestContext,
  workspaceId: string,
  name: string,
  scopes: readonly string[],
) {
  const created = await http.post(`${API_URL}/workspaces/${workspaceId}/api-tokens`, {
    data: { name, scopes, expiresInDays: null },
  });
  expect(created.status()).toBe(201);
  return ((await created.json()) as { secret: string }).secret;
}

export type Room = {
  workspaceId: string;
  run: string;
  admin: Actor;
  members: Record<string, Actor>;
  close: () => Promise<void>;
};

/**
 * An isolated workspace with an admin and one member per entry, each with a pre-issued
 * credential. Members are invited as editors so they can mint a token; `viewer` ones are then
 * demoted (a token outlives the role it was issued under, and shrinks with it).
 */
export async function openRoom(
  playwright: Playwright,
  label: string,
  members: Record<string, { role: Role; scopes?: readonly string[]; asAdmin?: boolean }>,
): Promise<Room> {
  const run = randomUUID().slice(0, 8);
  const meta = async (http: APIRequestContext) =>
    (await (await http.get(`${API_URL}/auth/me`)).json()) as { id: string; name: string };

  const adminEmail = `mx-${label}-admin-${run}@example.com`;
  const adminHttp = await signInApi(playwright, adminEmail, { request: true });
  const created = await adminHttp.post(`${API_URL}/workspaces`, {
    data: { name: `MX ${label} ${run}` },
  });
  expect(created.status()).toBe(201);
  const workspaceId = ((await created.json()) as { id: string }).id;
  const make = async (
    key: string,
    email: string,
    http: APIRequestContext,
    scopes: readonly string[],
  ): Promise<Actor> => {
    const secret = await issueSecret(http, workspaceId, `${label} ${key}`, scopes);
    const me = await meta(http);
    const client = await connectWithSecret(secret, `${label} ${key}`);
    return {
      key,
      email,
      userId: me.id,
      name: me.name,
      http,
      secret,
      mcp: new McpCaller(client, `${key}`),
    };
  };
  const admin = await make("admin", adminEmail, adminHttp, ALL_SCOPES);
  const actors: Record<string, Actor> = {};
  for (const [key, { role, scopes }] of Object.entries(members)) {
    const email = `mx-${label}-${key}-${run}@example.com`;
    const invited = await adminHttp.post(`${API_URL}/workspaces/${workspaceId}/members`, {
      data: { email, role: role === "admin" ? "admin" : "editor" },
    });
    expect(invited.status()).toBe(201);
    const http = await signInApi(playwright, email);
    actors[key] = await make(key, email, http, scopes ?? ALL_SCOPES);
    if (role === "viewer") {
      const demoted = await adminHttp.patch(
        `${API_URL}/workspaces/${workspaceId}/members/${actors[key].userId}`,
        { data: { role: "viewer" } },
      );
      expect(demoted.ok()).toBe(true);
    }
  }
  return {
    workspaceId,
    run,
    admin,
    members: actors,
    close: async () => {
      await Promise.all(
        [admin, ...Object.values(actors)].flatMap((actor) => [
          actor.mcp.close(),
          actor.http.dispose(),
        ]),
      );
    },
  };
}

/** Reads a JSON resource; text resources (the guide) come back as a string. */
export async function readResource(client: Agent, uri: string): Promise<unknown> {
  const { contents } = await client.readResource({ uri });
  const [first] = contents;
  if (!first || !("text" in first)) throw new Error(`${uri} has no text content`);
  try {
    return JSON.parse(first.text) as unknown;
  } catch {
    return first.text;
  }
}
