import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { AgentProjectController } from "./agent-project.controller";
import type { ProjectRole } from "@virta/schema";
import type { McpCredential } from "@virta/schema/oauth";

function setup(role: ProjectRole = "editor") {
  const projectId = randomUUID(),
    workspaceId = randomUUID(),
    assetId = randomUUID();
  const agent: McpCredential = {
    workspaceId,
    userId: randomUUID(),
    kind: "api_token",
    credentialId: randomUUID(),
    role: "editor",
    scopes: ["read", "write", "git"],
    clientName: "Studio",
  };
  const asset = { projectId, workspaceId, libraryId: null as string | null };
  const db = { select: () => ({ from: () => ({ where: () => [asset] }) }) };
  const remove = vi.fn(),
    record = vi.fn(),
    find = vi.fn();
  const usages = vi
    .fn()
    .mockResolvedValue({ usages: { [assetId]: [{ kind: "page", via: ["id"] }] } });
  const deps = [
    db,
    { resolve: () => ({ project: { workspaceId }, role }) },
    {},
    { remove },
    { usages },
    {},
    { record },
    { find },
    {},
    {},
  ] as unknown as ConstructorParameters<typeof AgentProjectController>;
  return {
    controller: new AgentProjectController(...deps),
    agent,
    asset,
    input: { projectId, assetId },
    remove,
    record,
    find,
    usages,
  };
}

it("requires confirmation for fresh references and attributes a forced removal to the owner", async () => {
  const { controller, agent, input, remove, usages, record } = setup();
  expect(await controller.remove(agent, input)).toMatchObject({
    deleted: false,
    usages: [{ kind: "page" }],
  });
  expect(usages).toHaveBeenCalledWith(input.projectId, agent.userId, true);
  expect(remove).not.toHaveBeenCalled();
  expect(await controller.remove(agent, { ...input, force: true })).toMatchObject({
    deleted: true,
  });
  expect(remove).toHaveBeenCalledWith(input.assetId, agent.userId);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ actorKind: "agent", actorId: agent.userId }),
  );
});
it("never overrides library ownership or project isolation with force", async () => {
  const { controller, agent, input, asset, remove } = setup();
  asset.projectId = randomUUID();
  await expect(controller.remove(agent, { ...input, force: true })).rejects.toMatchObject({
    code: "not_found",
  });
  asset.libraryId = randomUUID();
  await expect(controller.remove(agent, { ...input, force: true })).rejects.toMatchObject({
    code: "conflict",
  });
  expect(remove).not.toHaveBeenCalled();
});
it("rechecks live permissions and rejects foreign workspaces", async () => {
  const viewer = setup("viewer");
  await expect(viewer.controller.remove(viewer.agent, viewer.input)).rejects.toMatchObject({
    code: "forbidden",
  });
  const { controller, agent, input, find } = setup("guest-edit");
  await expect(
    controller.gitImport(agent, { op: "status", projectId: input.projectId, id: randomUUID() }),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect(find).not.toHaveBeenCalled();
  await expect(
    controller.references({ ...agent, workspaceId: randomUUID() }, input),
  ).rejects.toMatchObject({ code: "forbidden" });
});
it("only returns public build status fields", async () => {
  const { controller, agent, input, find } = setup();
  const id = randomUUID();
  find.mockResolvedValue({
    id,
    status: "ready",
    commit: "abc",
    log: "ok",
    installationRef: "internal",
  });
  expect(
    await controller.gitImport(agent, { op: "status", id, projectId: input.projectId }),
  ).toEqual({ id, status: "ready", commit: "abc", log: "ok" });
});
