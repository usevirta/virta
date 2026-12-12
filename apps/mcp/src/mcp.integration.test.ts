import { request } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { LockedError, OrphanedRefsError } from "@virta/schema/errors";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createServer, MCP_PATH } from "./server";
import { defineTool, ToolRegistry, type McpActor } from "./tools/registry";
import type { AgentSessions } from "./session/agent-session";
import type { AddressInfo } from "node:net";

const ACTOR: McpActor = {
  userId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  scopes: ["read"],
  credentialId: "00000000-0000-4000-8000-000000000003",
  credentialKind: "api_token",
  clientName: "Laptop",
};

const registry = new ToolRegistry()
  .register(
    defineTool({
      name: "stub.echo",
      title: "Echo",
      description: "Returns its input and the caller",
      input: z.object({ text: z.string().min(1), repeat: z.number().int().max(3).default(1) }),
      permission: "read",
      handler: ({ text, repeat }, { actor }) =>
        Promise.resolve({
          content: [{ type: "text", text: text.repeat(repeat) }],
          structuredContent: { text: text.repeat(repeat), userId: actor.userId },
        }),
    }),
  )
  .register(
    defineTool({
      name: "stub.locked",
      title: "Locked",
      description: "Always fails with a lock held by someone else",
      input: z.object({}),
      permission: "read",
      handler: () => Promise.reject(new LockedError("user:ada", "2026-12-12T10:00:00.000Z")),
    }),
  )
  .register(
    defineTool({
      name: "stub.orphans",
      title: "Orphans",
      description: "Always fails with orphaned references",
      input: z.object({}),
      permission: "read",
      handler: () => Promise.reject(new OrphanedRefsError(["flow:f1", "snapshot:s1"])),
    }),
  )
  .register(
    defineTool({
      name: "stub.crash",
      title: "Crash",
      description: "Fails with an unexpected error",
      input: z.object({}),
      permission: "read",
      handler: () => Promise.reject(new Error("database password is hunter2")),
    }),
  )
  .register(
    defineTool({
      name: "stub.write",
      title: "Write",
      description: "Needs the write scope",
      input: z.object({}),
      permission: "write",
      handler: () => Promise.resolve({ content: [] }),
    }),
  );

const server = createServer({
  registry,
  authenticate: (req) =>
    Promise.resolve(req.headers.authorization === "Bearer good" ? ACTOR : null),
});
let base = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function connect(token: string | null = "good"): Promise<Client> {
  const client = new Client({ name: "test", version: "1.0.0" });
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}${MCP_PATH}`), { requestInit: { headers } }),
  );
  return client;
}

describe("MCP server over Streamable HTTP", () => {
  it("lists the registered tools with their input schemas", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "stub.echo",
      "stub.locked",
      "stub.orphans",
      "stub.crash",
      "stub.write",
    ]);
    const echo = tools.find((tool) => tool.name === "stub.echo");
    expect(echo).toMatchObject({ title: "Echo", description: "Returns its input and the caller" });
    expect(echo?.inputSchema).toMatchObject({
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    });
    await client.close();
  });

  it("calls a tool as the authenticated actor", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "stub.echo",
      arguments: { text: "hi", repeat: 2 },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ text: "hihi", userId: ACTOR.userId });
    await client.close();
  });

  it("answers invalid input with a validation error carrying zod paths", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "stub.echo", arguments: { text: "", repeat: 9 } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      code: "validation",
      issues: [
        { path: ["text"], code: "too_small" },
        { path: ["repeat"], code: "too_big" },
      ],
    });
    const [content] = result.content as { type: string; text: string }[];
    expect(JSON.parse(content?.text ?? "")).toEqual(result.structuredContent);
    await client.close();
  });

  it("serializes domain errors with their documented fields", async () => {
    const client = await connect();
    expect(
      (await client.callTool({ name: "stub.locked", arguments: {} })).structuredContent,
    ).toEqual({
      code: "locked",
      message: "Locked by another actor",
      holder: "user:ada",
      since: "2026-12-12T10:00:00.000Z",
    });
    expect(
      (await client.callTool({ name: "stub.orphans", arguments: {} })).structuredContent,
    ).toEqual({
      code: "orphaned_refs",
      message: "Operation would orphan references",
      refs: ["flow:f1", "snapshot:s1"],
    });
    const crash = await client.callTool({ name: "stub.crash", arguments: {} });
    expect(crash.structuredContent).toEqual({ code: "internal", message: "Internal error" });
    expect(JSON.stringify(crash)).not.toContain("hunter2");
    await client.close();
  });

  it("refuses calls without credentials or without the required scope", async () => {
    const anonymous = await connect(null);
    const denied = await anonymous.callTool({ name: "stub.echo", arguments: { text: "" } });
    expect(denied).toMatchObject({ isError: true, structuredContent: { code: "unauthenticated" } });
    await anonymous.close();

    const client = await connect();
    const forbidden = await client.callTool({ name: "stub.write", arguments: {} });
    expect(forbidden).toMatchObject({ isError: true, structuredContent: { code: "forbidden" } });
    await client.close();
  });

  it("rejects requests whose Host or Origin is not allowed", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    const foreign = await fetch(`${base}${MCP_PATH}`, {
      method: "POST",
      headers: { ...headers, origin: "https://evil.example" },
      body,
    });
    expect(foreign.status).toBe(403);

    // A rebinding request carries a foreign Host and, from non-browser code, no Origin at all.
    const status = await new Promise<number | undefined>((resolvePromise, reject) => {
      const req = request(`${base}${MCP_PATH}`, {
        method: "POST",
        headers: { ...headers, host: "evil.example" },
      });
      req.on("response", (res) => {
        res.resume();
        resolvePromise(res.statusCode);
      });
      req.on("error", reject);
      req.end(body);
    });
    expect(status).toBe(403);
  });

  it("keeps the health endpoint", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
  });
});

describe("legacy client sessions", () => {
  const OTHER: McpActor = { ...ACTOR, credentialId: "00000000-0000-4000-8000-000000000004" };
  const closed: string[] = [];
  // Agent sessions stand-in: reports the MCP client session a call arrived in.
  const sessions = {
    forProject: (_actor: McpActor, _projectId: string, mcpSessionId: string | null) =>
      Promise.resolve({ id: mcpSessionId ?? "none" }),
  } as unknown as AgentSessions;
  const legacyRegistry = new ToolRegistry({ sessions }).register(
    defineTool({
      name: "stub.session",
      title: "Session",
      description: "Returns the agent session the call runs in",
      input: z.object({}),
      permission: "read",
      handler: async (_input, { session }) => {
        const agent = await session("00000000-0000-4000-8000-000000000009");
        return { content: [], structuredContent: { agentSession: agent.id } };
      },
    }),
  );
  const legacyServer = createServer({
    registry: legacyRegistry,
    authenticate: (req) =>
      Promise.resolve(
        req.headers.authorization === "Bearer good"
          ? ACTOR
          : req.headers.authorization === "Bearer other"
            ? OTHER
            : null,
      ),
    onClientSessionClosed: (id) => closed.push(id),
  });
  let url = "";

  beforeAll(async () => {
    await new Promise<void>((resolve) => legacyServer.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(legacyServer.address() as AddressInfo).port}${MCP_PATH}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => legacyServer.close(resolve));
  });

  const PROTOCOL = "2025-06-18";
  const post = (token: string, body: unknown, sessionId?: string) =>
    fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(sessionId ? { "mcp-session-id": sessionId, "mcp-protocol-version": PROTOCOL } : {}),
      },
      body: JSON.stringify(body),
    });

  /** The JSON-RPC message of a JSON or single-event SSE response. */
  const messageOf = async (res: Response) => {
    const text = await res.text();
    const data = text.startsWith("{")
      ? text
      : text
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .at(-1);
    return JSON.parse(data ?? "null") as { result?: { structuredContent?: unknown } };
  };

  async function initialize(token: string): Promise<string> {
    const res = await post(token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: "legacy", version: "1.0.0" },
      },
    });
    expect(res.status).toBe(200);
    await res.text();
    const id = res.headers.get("mcp-session-id") ?? "";
    expect(id).not.toBe("");
    const initialized = await post(
      token,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      id,
    );
    expect(initialized.status).toBe(202);
    return id;
  }

  const callSession = async (token: string, sessionId: string) => {
    const res = await post(
      token,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "stub.session", arguments: {} },
      },
      sessionId,
    );
    return { status: res.status, message: res.status === 200 ? await messageOf(res) : null };
  };

  it("gives each client its own session, bound to the credential that opened it", async () => {
    const first = await initialize("good");
    const second = await initialize("good");
    expect(first).not.toBe(second);

    const call = await callSession("good", first);
    expect(call.message?.result?.structuredContent).toEqual({ agentSession: first });
    expect((await callSession("good", second)).message?.result?.structuredContent).toEqual({
      agentSession: second,
    });
    // Another credential cannot use the session, nor can an unknown id be used.
    expect((await callSession("other", first)).status).toBe(404);
    expect((await callSession("good", "00000000-0000-4000-8000-00000000dead")).status).toBe(404);

    const ended = await fetch(url, {
      method: "DELETE",
      headers: {
        authorization: "Bearer good",
        "mcp-session-id": first,
        "mcp-protocol-version": PROTOCOL,
      },
    });
    expect(ended.status).toBe(200);
    expect(closed).toContain(first);
    expect((await callSession("good", first)).status).toBe(404);
  });
});
