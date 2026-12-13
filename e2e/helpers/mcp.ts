import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, type APIRequestContext } from "@playwright/test";

export const API_URL = `http://localhost:${process.env["API_PORT"] ?? "3101"}`;
export const MCP_URL = `http://localhost:${process.env["MCP_PORT"] ?? "3103"}/mcp`;

type Content = { type: string; text?: string; data?: string; mimeType?: string };
export type ToolResult = {
  isError?: boolean;
  structuredContent?: unknown;
  content: Content[];
};

/** The id of the signed-in user's only workspace. */
export async function workspaceId(request: APIRequestContext) {
  const response = await request.get(`${API_URL}/workspaces`);
  expect(response.ok()).toBe(true);
  const [first] = (await response.json()) as { id: string }[];
  if (!first) throw new Error("The signed-in user has no workspace");
  return first.id;
}

/** Connects an MCP client with a bearer credential: an API token secret or an OAuth access token. */
export async function connectWithSecret(secret: string, name = "e2e") {
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      requestInit: { headers: { authorization: `Bearer ${secret}` } },
    }),
  );
  return client;
}

/** Issues a personal API token for the signed-in user and connects an MCP client with it. */
export async function connectAgent(request: APIRequestContext, scopes: string[]) {
  const workspace = await workspaceId(request);
  const created = await request.post(`${API_URL}/workspaces/${workspace}/api-tokens`, {
    data: { name: `e2e-${Date.now()}`, scopes, expiresInDays: null },
  });
  expect(created.status()).toBe(201);
  const { secret } = (await created.json()) as { secret: string };
  return { client: await connectWithSecret(secret), workspace };
}

export type Agent = Awaited<ReturnType<typeof connectAgent>>["client"];

/** Calls a tool and returns its structured result, failing the test on a tool error. */
export async function callTool<T = Record<string, unknown>>(
  client: Agent,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  expect(result.isError ?? false, `${name}: ${JSON.stringify(result.content)}`).toBe(false);
  return result.structuredContent as T;
}

/** Calls a tool that is expected to fail and returns its error. */
export async function callToolError(
  client: Agent,
  name: string,
  args: Record<string, unknown>,
): Promise<{ code: string; message: string }> {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  expect(result.isError, `${name} should fail`).toBe(true);
  return result.structuredContent as { code: string; message: string };
}

/** Like callTool, but also returns the raw content blocks (images included). */
export async function callToolRaw(client: Agent, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  expect(result.isError ?? false, `${name}: ${JSON.stringify(result.content)}`).toBe(false);
  return result;
}

/**
 * Renders run in the worker from the persisted document, a moment after an agent's last write.
 * Retries a tool until the target is visible there; any other failure is final.
 */
export async function callToolPersisted<T = Record<string, unknown>>(
  client: Agent,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  let result: ToolResult | undefined;
  await expect
    .poll(
      async () => {
        result = await client.callTool({ name, arguments: args });
        const code = (result.structuredContent as { code?: string } | undefined)?.code;
        if (result.isError && code !== "not_found") {
          throw new Error(`${name}: ${JSON.stringify(result.content)}`);
        }
        return result.isError ?? false;
      },
      { message: `${name} sees the persisted project`, timeout: 30_000 },
    )
    .toBe(false);
  return result?.structuredContent as T;
}

/** Like callToolPersisted, but returns the raw result (images included). */
export async function callToolRawPersisted(
  client: Agent,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  let result: ToolResult | undefined;
  await expect
    .poll(
      async () => {
        result = await client.callTool({ name, arguments: args });
        const code = (result.structuredContent as { code?: string } | undefined)?.code;
        if (result.isError && code !== "not_found") {
          throw new Error(`${name}: ${JSON.stringify(result.content)}`);
        }
        return result.isError ?? false;
      },
      { message: `${name} sees the persisted project`, timeout: 30_000 },
    )
    .toBe(false);
  return result!;
}
