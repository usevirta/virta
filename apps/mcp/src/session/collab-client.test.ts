import { HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { afterEach, expect, it, vi } from "vitest";
import { AgentCollabClient } from "./collab-client";

const options = {
  url: "ws://localhost:3102",
  agentToken: "a".repeat(64),
  sessionId: crypto.randomUUID(),
  agentId: "test-agent",
  sessionSecret: "a".repeat(64),
  label: "Test",
  rootDocId: crypto.randomUUID(),
};

afterEach(() => {
  vi.restoreAllMocks();
});

it("shares providers, publishes only on the root and clears awareness before closing the socket", async () => {
  vi.spyOn(HocuspocusProviderWebsocket.prototype, "connect").mockResolvedValue(undefined);
  const attach = vi.spyOn(HocuspocusProviderWebsocket.prototype, "attach");
  const connecting = AgentCollabClient.connect(options);
  const root = attach.mock.calls[0]![0];
  root.synced = true;
  const client = await connecting;
  const socket = root.configuration.websocketProvider;
  const onDestroy = vi.fn(() => root.awareness?.getLocalState());
  socket.on("destroy", onDestroy);
  try {
    expect(await client.open(options.rootDocId)).toBe(root.document);
    expect(root.awareness?.getLocalState()).toMatchObject({
      presence: { actor: { id: options.sessionId, agentId: options.agentId } },
    });
    const id = crypto.randomUUID();
    const reads = [client.open(id), client.open(id)];
    expect(attach).toHaveBeenCalledTimes(2);
    const source = attach.mock.calls[1]![0];
    expect(source.awareness).toBeNull();
    source.synced = true;
    for (const doc of await Promise.all(reads)) expect(doc).toBe(source.document);
    const pending = client.open(crypto.randomUUID());
    client.close();
    await expect(pending).rejects.toThrow("Collab document closed");
    expect(onDestroy).toHaveReturnedWith(null);
    expect(socket.configuration.providerMap.size).toBe(0);
  } finally {
    client.close();
  }
  expect(onDestroy).toHaveBeenCalledOnce();
});

it("reports an unreachable collab server when the socket never opens", async () => {
  vi.spyOn(HocuspocusProviderWebsocket.prototype, "connect").mockResolvedValue(undefined);
  await expect(AgentCollabClient.connect({ ...options, syncTimeoutMs: 1 })).rejects.toMatchObject({
    code: "conflict",
    message: "Collab server unreachable",
  });
});

it("isolates a reopened document from the previous provider's pending detach", async () => {
  vi.spyOn(HocuspocusProviderWebsocket.prototype, "connect").mockResolvedValue(undefined);
  const attach = vi.spyOn(HocuspocusProviderWebsocket.prototype, "attach");
  const connecting = AgentCollabClient.connect(options);
  const root = attach.mock.calls[0]![0];
  root.synced = true;
  const client = await connecting;
  try {
    const id = crypto.randomUUID();
    const first = client.open(id);
    const previous = attach.mock.calls[1]![0];
    previous.synced = true;
    await first;

    client.release(id);
    const second = client.open(id);
    const current = attach.mock.calls[2]![0];
    current.synced = true;
    await second;

    const socket = root.configuration.websocketProvider;
    expect(current.configuration.websocketProvider).toBe(socket);
    expect(current.configuration.name).toBe(previous.configuration.name);
    expect(current.effectiveName).not.toBe(previous.effectiveName);
    const routes = socket.configuration.providerMap;
    expect(routes.has(previous.effectiveName)).toBe(false);
    expect(routes.get(current.effectiveName)).toBe(current);
    expect(routes.get(root.effectiveName)).toBe(root);
  } finally {
    client.close();
  }
});
