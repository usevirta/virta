import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { ConflictError, ForbiddenError, RateLimitedError } from "@virta/schema/errors";
import { expect, it, vi } from "vitest";
import { ProjectsService } from "../projects/projects.service";
import { assertCanManage, assertOtherUser } from "../workspaces/access";
import { assertAdminRemains, assertInviteBudget } from "../workspaces/members.service";

it("requires admin for any member role grant and protects the last admin and credential owner", () => {
  for (const role of ["viewer", "editor"] as const)
    expect(() => assertCanManage(role)).toThrow(ForbiddenError);
  expect(() => assertCanManage("admin")).not.toThrow();
  for (const action of ["removed", "demoted"] as const) {
    expect(() => assertAdminRemains(1, action)).toThrow(ConflictError);
    expect(() => assertAdminRemains(2, action)).not.toThrow();
  }
  const actor = randomUUID();
  expect(() => assertOtherUser(actor, actor.toUpperCase())).toThrow(ForbiddenError);
  expect(() => assertOtherUser(actor, randomUUID())).not.toThrow();
});

it("charges guest and member invitations to the same user and workspace budgets", async () => {
  const hit = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new RateLimitedError(10));
  await expect(
    assertInviteBudget(
      { hit },
      { INVITE_USER_LIMIT: 5, INVITE_WORKSPACE_LIMIT: 7, INVITE_RATE_WINDOW_SECONDS: 60 },
      "workspace",
      "user",
    ),
  ).rejects.toThrow(RateLimitedError);
  expect(hit.mock.calls).toEqual([
    [{ key: "invite:user:user", limit: 5, windowSeconds: 60 }],
    [{ key: "invite:workspace:workspace", limit: 7, windowSeconds: 60 }],
  ]);
});

function projectFixture(archived: boolean) {
  const update = vi.fn(),
    record = vi.fn(),
    changed = vi.fn();
  const db = { transaction: (run: (tx: unknown) => unknown) => run({ update }) };
  type Args = ConstructorParameters<typeof ProjectsService>;
  const service = new ProjectsService(
    db as unknown as Args[0],
    { record } as unknown as Args[1],
    { changed } as unknown as Args[2],
  );
  const project = {
    id: randomUUID(),
    workspaceId: randomUUID(),
    name: "First",
    slug: "first",
    createdAt: new Date(),
    createdBy: randomUUID(),
    archivedAt: archived ? new Date() : null,
  };
  vi.spyOn(service, "resolve").mockResolvedValue({
    project,
    role: "editor",
    rootDocId: randomUUID(),
  });
  return { service, project, update, record, changed };
}

it.each([true, false])(
  "repeating archived=%s neither writes nor emits another event",
  async (archived) => {
    const { service, project, update, record, changed } = projectFixture(archived);
    await service.setArchived(project.id, project.createdBy, archived, project.workspaceId);
    expect(update).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  },
);

it("blocks project management while archived and permits it after restore", async () => {
  const { service, project, update, changed } = projectFixture(true);
  const rename = () => service.rename(project.id, project.createdBy, "Second");
  await expect(rename()).rejects.toThrow(ForbiddenError);
  await expect(
    service.rename(project.id, project.createdBy, "Second", project.workspaceId),
  ).rejects.toThrow(ForbiddenError);
  expect(update).not.toHaveBeenCalled();

  update.mockReturnValue({
    set: (values: Partial<typeof project>) => ({
      where: () => ({ returning: () => [Object.assign(project, values)] }),
    }),
  });
  await service.setArchived(project.id, project.createdBy, false);
  expect(changed).toHaveBeenCalledWith({ projectId: project.id });
  await expect(rename()).resolves.toMatchObject({ name: "Second", archivedAt: null });
});
