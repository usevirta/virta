import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { createProjectDoc, projectDoc, ImportId, AssetId, newId } from "@virta/schema";
import { expect, it, vi } from "vitest";
import { AuditService } from "../audit/audit.service";
import { RateLimiter } from "../auth/rate-limiter";
import { CONFIG } from "../config/config";
import { DB } from "../db/db.module";
import { seal } from "../git/crypto";
import { grantKey } from "../git/github-app";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { CreateGitImport, GitImportsController } from "./git-imports.controller";
import { GitImportsService, removePublishedImports } from "./git-imports.service";

const source = {
  kind: "git",
  repo: "https://github.com/acme/ui.git",
  entry: "src/index.ts",
  build: "vite",
  ref: "main",
};
it("accepts private imports without accepting credentials", () => {
  expect(CreateGitImport.safeParse({ ...source, private: true }).success).toBe(true);
  expect(CreateGitImport.safeParse({ ...source, token: "pat" }).success).toBe(false);
});
it("checks Git permissions before listing project sources", async () => {
  const access = vi.fn().mockRejectedValueOnce(new Error("Denied"));
  const rows = [{ id: "1", source }];
  const select = vi.fn(() => ({ from: () => ({ where: () => ({ orderBy: () => rows }) }) }));
  const module = await Test.createTestingModule({
    controllers: [GitImportsController],
    providers: [
      { provide: GitImportsService, useValue: { access } },
      { provide: DB, useValue: { select } },
      { provide: CONFIG, useValue: {} },
      { provide: REDIS, useValue: {} },
    ],
  }).compile();
  const controller = module.get(GitImportsController);
  await expect(controller.list("project", "viewer")).rejects.toThrow("Denied");
  expect(access).toHaveBeenCalledWith("project", "viewer");
  expect(select).not.toHaveBeenCalled();
  await expect(controller.list("project", "editor")).resolves.toEqual(rows);
  await module.close();
});

async function pushModule(rows: { source: typeof source; createdBy: string; id: string }[]) {
  return Test.createTestingModule({
    providers: [
      GitImportsService,
      { provide: DB, useValue: { select: () => ({ from: () => ({ where: () => rows }) }) } },
      ...[REDIS, AuditService, ProjectsService, RateLimiter].map((provide) => ({
        provide,
        useValue: {},
      })),
    ],
  }).compile();
}

it("continues a push when the first matching import fails to enqueue", async () => {
  const rows = [
    { source, createdBy: "first", id: "1" },
    { source, createdBy: "second", id: "2" },
  ];
  const module = await pushModule(rows);
  const imports = module.get(GitImportsService);
  const enqueue = vi
    .spyOn(imports, "enqueue")
    .mockRejectedValueOnce(new Error("Access denied"))
    .mockResolvedValue({ id: "2", runId: "11111111-1111-4111-8111-111111111111" });
  await imports.push("acme/ui", "refs/heads/main");
  expect(enqueue.mock.calls).toEqual([
    [rows[0], "first", "webhook"],
    [rows[1], "second", "webhook"],
  ]);
  await module.close();
});

it("enqueues only the pushed repository and branch, including fully qualified refs", async () => {
  const rows = [
    source,
    { ...source, ref: "refs/heads/main" },
    { ...source, ref: "next" },
    { ...source, ref: "refs/tags/main" },
    { ...source, repo: "https://github.com/acme/other" },
  ].map((source, id) => ({ source, createdBy: "actor", id: String(id) }));
  const module = await pushModule(rows);
  const imports = module.get(GitImportsService);
  const enqueue = vi
    .spyOn(imports, "enqueue")
    .mockResolvedValue({ id: "id", runId: "11111111-1111-4111-8111-111111111111" });
  await imports.push("Acme/ui", "refs/heads/main");
  expect(enqueue.mock.calls).toEqual([
    [rows[0], "actor", "webhook"],
    [rows[1], "actor", "webhook"],
  ]);
  await module.close();
});

it("authorizes a private source against the project grant and stores only the installation", async () => {
  const key = Buffer.alloc(32, 7);
  const grant = seal(key, grantKey("project", "actor"), {
    installation: "42",
    token: "user-token",
  });
  const enqueue = vi.fn();
  const module = await Test.createTestingModule({
    controllers: [GitImportsController],
    providers: [
      {
        provide: CONFIG,
        useValue: {
          GITHUB_APP_ID: "123",
          GITHUB_APP_SLUG: "app",
          GITHUB_APP_CLIENT_ID: "client",
          GITHUB_APP_CLIENT_SECRET: "secret",
          GITHUB_APP_WEBHOOK_SECRET: "hook",
          GITHUB_APP_PRIVATE_KEY: "pem",
          GIT_ENCRYPTION_KEY: key.toString("hex"),
        },
      },
      { provide: DB, useValue: {} },
      { provide: REDIS, useValue: { get: () => grant.toString("base64") } },
      { provide: GitImportsService, useValue: { access: vi.fn(), enqueue } },
    ],
  }).compile();
  const request = vi.fn(() =>
    Promise.resolve(
      Response.json({
        repositories: [
          {
            id: 2,
            full_name: "Acme/UI",
            default_branch: "main",
            permissions: { push: false, pull: true },
          },
        ],
      }),
    ),
  );
  vi.stubGlobal("fetch", request);
  try {
    const controller = module.get(GitImportsController);
    const input = CreateGitImport.parse({ ...source, private: true });
    await expect(
      controller.create("project", "actor", { ...input, repo: "https://github.com/acme/other" }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(enqueue).not.toHaveBeenCalled();
    await controller.create("project", "actor", input);
    expect(request).toHaveBeenCalledWith(
      "https://api.github.com/user/installations/42/repositories?per_page=100&page=1",
      expect.anything(),
    );
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ source, installationRef: "42" }),
      "actor",
      "create",
    );
    expect(JSON.stringify(enqueue.mock.calls)).not.toContain("user-token");
  } finally {
    vi.unstubAllGlobals();
    await module.close();
  }
});

it("removes published entries but preserves a pin replaced by the editor", () => {
  const doc = createProjectDoc(
    {
      libraryPrefix: "app",
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
    },
    "system",
  );
  const { imports } = projectDoc(doc);
  const importId = ImportId.parse(newId()),
    esmId = ImportId.parse(newId()),
    cssId = ImportId.parse(newId());
  const esmAssetId = AssetId.parse("3b2fb0bb-b76a-424e-89d5-657bf1193822"),
    replacement = AssetId.parse("906161fc-b8ff-4101-8c40-8d49ef540ce0");
  const publishedSource = CreateGitImport.parse(source);
  imports.set(importId, publishedSource, "system");
  imports.set(esmId, { kind: "esm", assetId: esmAssetId, registers: [] }, "system");
  imports.set(cssId, { kind: "css", assetId: replacement }, "system");
  removePublishedImports(doc, {
    importId,
    esmId,
    cssId,
    esmAssetId,
    cssAssetId: esmAssetId,
    publishedSource,
  });
  expect(imports.get(importId)).toBeUndefined();
  expect(imports.get(esmId)).toBeUndefined();
  expect(imports.get(cssId)).toMatchObject({ assetId: replacement });
});
