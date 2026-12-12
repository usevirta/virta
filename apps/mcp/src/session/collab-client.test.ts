import { expect, it, vi } from "vitest";
import { AgentCollabClient } from "./collab-client";

vi.mock("@hocuspocus/provider");

it("reports an unreachable collab server when the socket never opens", async () => {
  await expect(
    AgentCollabClient.connect({
      url: "ws://localhost:3102",
      agentToken: "a".repeat(64),
      sessionId: crypto.randomUUID(),
      sessionSecret: "a".repeat(64),
      label: "Test",
      rootDocId: crypto.randomUUID(),
      syncTimeoutMs: 1,
    }),
  ).rejects.toMatchObject({ code: "conflict", message: "Collab server unreachable" });
});
