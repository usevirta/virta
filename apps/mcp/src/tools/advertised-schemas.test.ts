import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { MCP_SCOPES } from "@virta/schema";
import { expect, it } from "vitest";
import { registerAll } from "./register-all";
import { ToolRegistry, type McpActor } from "./registry";

const actor: McpActor = {
  userId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  scopes: [...MCP_SCOPES],
  credentialId: "00000000-0000-4000-8000-000000000003",
  credentialKind: "oauth",
  clientName: "Client",
};

const STANDARD_FORMATS = ["date-time", "date", "time", "duration", "email", "hostname"].concat([
  "ipv4",
  "ipv6",
  "uri",
  "uri-reference",
  "uuid",
]);

/** Problems a strict client (ChatGPT) rejects a whole tool list for, with their paths. */
function problems(schema: unknown, path: string): string[] {
  if (typeof schema === "boolean") return [];
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
    return [`${path}: not a schema`];
  }
  const node = schema as Record<string, unknown>;
  const found: string[] = [];
  const types = ([] as unknown[]).concat(node["type"] ?? []);
  if (types.length === 0 && !["anyOf", "allOf", "enum", "const"].some((key) => key in node)) {
    found.push(`${path}: no type`);
  }
  if (types.includes("array") && !("items" in node)) found.push(`${path}: array without items`);
  for (const key of ["oneOf", "prefixItems", "propertyNames", "$schema", "contentEncoding"]) {
    if (key in node) found.push(`${path}: ${key}`);
  }
  if (typeof node["pattern"] === "string" && /\\[pP]\{/.test(node["pattern"])) {
    found.push(`${path}: unicode property regex`);
  }
  if (typeof node["format"] === "string" && !STANDARD_FORMATS.includes(node["format"])) {
    found.push(`${path}: format ${node["format"]}`);
  }
  const properties = node["properties"];
  if (properties !== undefined) {
    if (properties === null || typeof properties !== "object" || Array.isArray(properties)) {
      found.push(`${path}: properties is not a map`);
    } else {
      for (const [name, child] of Object.entries(properties)) {
        found.push(...problems(child, `${path}.${name}`));
      }
    }
  }
  for (const key of ["anyOf", "allOf"]) {
    const list = node[key];
    if (Array.isArray(list))
      list.forEach((child, i) => found.push(...problems(child, `${path}/${key}/${i}`)));
  }
  for (const key of ["items", "additionalProperties"]) {
    const child = node[key];
    if (child !== undefined && typeof child !== "boolean")
      found.push(...problems(child, `${path}/${key}`));
  }
  return found;
}

it("advertises every tool schema in the subset strict clients accept", async () => {
  const registry = new ToolRegistry();
  registerAll(registry, { db: {} as never, apiUrl: "http://127.0.0.1:1" });
  const server = new McpServer({ name: "test", version: "1" });
  registry.install(server, () => actor);
  const client = new Client({ name: "test", version: "1" });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  try {
    const { tools } = await client.listTools();
    expect(tools.length).toBe(registry.list().length);
    const found = tools.flatMap((tool) => problems(tool.inputSchema, tool.name));
    expect(found).toEqual([]);
    for (const tool of tools) expect(tool.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  } finally {
    await client.close();
    await server.close();
  }
});
