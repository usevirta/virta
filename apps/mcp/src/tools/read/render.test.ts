import { randomUUID } from "node:crypto";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { createSection, markWireframe, updateWireframe } from "@virta/schema/ops";
import { BOARD, emptyProject } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import { ToolRegistry, type McpActor } from "../registry";
import { MAX_RESPONSE_CHARS } from "./common";
import { registerRenderTools } from "./render";
import { registerWireframeRead } from "./wireframe";
import type { AgentSessions } from "../../session/agent-session";
import type { Db } from "@virta/schema/db";

vi.mock("@virta/schema/agent-sessions", () => ({
  findLiveAgentSession: vi.fn(() =>
    Promise.resolve({
      projectId,
      workspaceId: actor.workspaceId,
      scopes: ["read"],
    }),
  ),
}));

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
  const session = {
    id: randomUUID(),
    sessionSecret: "test",
    projectId,
    workspaceId: actor.workspaceId,
    project: vi.fn(),
  };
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

function wireframeSetup() {
  const { registry, request, session } = setup();
  const project = emptyProject();
  session.project.mockResolvedValue(project);
  const { id: sectionId } = createSection(project, BOARD, {
    name: "Store",
    x: 0,
    y: 0,
    w: 640,
    h: 480,
  });
  registerWireframeRead(registry, { apiUrl: "https://api.test", request, db: {} as Db });
  const read = () => registry.call("wireframe.read", { projectId, sectionId }, actor);
  return { request, read, project, sectionId, session };
}

it("rejects a cached session after access is revoked before reading the document", async () => {
  const { read, session, request } = wireframeSetup();
  vi.mocked(findLiveAgentSession).mockResolvedValueOnce(null);
  expect((await read()).structuredContent).toMatchObject({ code: "forbidden" });
  expect(session.project).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("rejects malformed wireframe metadata before rendering", async () => {
  const { project, sectionId, read, request } = wireframeSetup();
  markWireframe(project, BOARD, sectionId, true);
  project.boards.at(BOARD)!.record("nodes")!.at(sectionId)!.y.set("wireframe", { brief: 42 });
  expect((await read()).structuredContent).toMatchObject({
    code: "validation",
    issues: [{ path: ["sectionId"] }],
  });
  expect(request).not.toHaveBeenCalled();
});

it("rejects oversized wireframe JSON before rendering", async () => {
  const { project, sectionId, read, request } = wireframeSetup();
  markWireframe(project, BOARD, sectionId, true);
  updateWireframe(project, BOARD, sectionId, { brief: "x".repeat(MAX_RESPONSE_CHARS) });
  expect((await read()).structuredContent).toMatchObject({
    code: "validation",
    issues: [{ code: "response_too_large" }],
  });
  expect(request).not.toHaveBeenCalled();
});

it("validates the live wireframe and combines its JSON and section render in one read", async () => {
  const { project, sectionId, read, request } = wireframeSetup();
  expect((await read()).structuredContent).toMatchObject({ code: "validation" });
  expect(request).not.toHaveBeenCalled();
  markWireframe(project, BOARD, sectionId, true);
  request.mockResolvedValue(Response.json({ png: "AQID" }));
  const result = await read();
  expect(result.structuredContent).toMatchObject({
    section: { id: sectionId, name: "Store" },
    screens: [{ key: "main" }],
  });
  expect(result.content).toEqual([
    { type: "text", text: JSON.stringify(result.structuredContent) },
    { type: "image", mimeType: "image/png", data: "AQID" },
  ]);
  expect(JSON.parse(request.mock.calls[0]?.[1]?.body as string)).toEqual({
    kind: "board.render",
    boardId: BOARD,
    nodeId: sectionId,
  });
});
