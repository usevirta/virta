import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { ToolRegistry, type McpActor } from "../registry";
import { registerReadTools } from "./index";
import type { AgentSessions } from "../../session/agent-session";
import type { Db } from "@virta/schema/db";

vi.mock("@virta/schema/agent-sessions", () => ({
  findLiveAgentSession: vi.fn().mockResolvedValue(null),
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
const reads = [
  ["page.get", { pageId: "page00000001" }],
  ["asset.list", {}],
  ["asset.get", { assetId: randomUUID() }],
  ["comment.list", {}],
  ["comment.get", { threadId: randomUUID() }],
  ["version.list", {}],
] as const;
it.each(reads)("refuses %s after the cached session loses access", async (name, args) => {
  const sessions = {
    forProject: vi
      .fn()
      .mockResolvedValue({ id: randomUUID(), projectId, workspaceId: actor.workspaceId }),
  };
  const registry = registerReadTools(
    new ToolRegistry({ sessions: sessions as unknown as AgentSessions }),
    { db: {} as Db, apiUrl: "https://api.test" },
  );
  const result = await registry.call(name, { projectId, ...args }, actor);
  expect(result.structuredContent).toMatchObject({ code: "forbidden" });
});
