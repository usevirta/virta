import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { ToolRegistry, type McpActor } from "../registry";
import { registerRenderTools } from "./render";
import type { AgentSessions } from "../../session/agent-session";

const actor: McpActor = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  scopes: ["read"],
  credentialId: randomUUID(),
  credentialKind: "api_token",
  clientName: "Studio",
};
const projectId = randomUUID();
const page = { projectId, pageId: "page00000001", viewport: { width: 320, height: 240 } };
const board = { projectId, boardId: "board0000001", nodeId: "frame0000001" };
function setup() {
  const session = { id: randomUUID(), sessionSecret: "test" };
  const sessions = { forProject: vi.fn().mockResolvedValue(session) };
  const registry = new ToolRegistry({ sessions: sessions as unknown as AgentSessions });
  const request = vi.fn<typeof fetch>();
  registerRenderTools(registry, { apiUrl: "https://api.test", request });
  return { registry, request, session };
}
it.each([
  ["page.render", page],
  ["board.render", board],
] as const)("returns %s as MCP image content using the session project", async (name, args) => {
  const { registry, request, session } = setup();
  request.mockResolvedValue(Response.json({ png: "AQID" }));
  const result = await registry.call(name, args, actor);
  expect(result.content).toEqual([{ type: "image", mimeType: "image/png", data: "AQID" }]);
  expect(request.mock.calls[0]?.[0]).toBe(
    "https://api.test/agent-actions/" + session.id + "/render",
  );
  const body = JSON.parse(request.mock.calls[0]?.[1]?.body as string) as Record<string, unknown>;
  expect(body.kind).toBe(name);
  expect(body).not.toHaveProperty("projectId");
});
it("rejects oversized viewports and ambiguous or absent board crops before dispatch", async () => {
  const { registry, request } = setup();
  for (const [name, args] of [
    ["page.dom", { ...page, viewport: { width: 4097, height: 1 } }],
    ["board.render", { ...board, area: { x: 1, y: 2, w: 3, h: 4 } }],
    ["board.render", { projectId, boardId: board.boardId }],
  ] as const) {
    expect((await registry.call(name, args, actor)).structuredContent).toMatchObject({
      code: "validation",
    });
  }
  expect(request).not.toHaveBeenCalled();
});
it("preserves DOM truncation and structured render timeouts", async () => {
  const { registry, request } = setup();
  const dom = { nodes: [], truncated: true };
  request.mockResolvedValueOnce(Response.json(dom));
  expect((await registry.call("page.dom", page, actor)).structuredContent).toEqual(dom);
  const error = {
    code: "conflict",
    message: "Render timed out",
    details: { reason: "render_timeout" },
  };
  request.mockResolvedValueOnce(Response.json({ error }, { status: 409 }));
  expect((await registry.call("page.dom", page, actor)).structuredContent).toMatchObject({
    code: "conflict",
    reason: "render_timeout",
    message: "Render timed out",
  });
});
