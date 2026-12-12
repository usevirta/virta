import "reflect-metadata";
import {
  createCipheriv,
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import { Test } from "@nestjs/testing";
import { expect, it, vi } from "vitest";
import { AuditService } from "../audit/audit.service";
import { RateLimiter } from "../auth/rate-limiter";
import { toErrorResponse } from "../common/errors";
import { CONFIG } from "../config/config";
import { DB } from "../db/db.module";
import { GitImportsService } from "../imports/git-imports.service";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { ConnectionsController, GitConnections } from "./connections.controller";
import { seal, unseal, verified } from "./crypto";
import { github, SaveSettings, Settings } from "./github-app";

it("authenticates the ciphertext and project binding with a fresh nonce", () => {
  const key = randomBytes(32),
    value = { token: "private-installation-token" };
  const bytes = seal(key, "project-a", value);
  expect(bytes.includes(value.token)).toBe(false);
  expect(bytes.equals(seal(key, "project-a", value))).toBe(false);
  expect(unseal(key, "project-a", bytes)).toEqual(value);
  expect(() => unseal(key, "project-b", bytes)).toThrow();
  bytes[20] = bytes[20]! ^ 1;
  expect(() => unseal(key, "project-a", bytes)).toThrow();
});
it("checks webhook signatures against the original bytes", () => {
  const raw = Buffer.from('{ "action": "deleted" }');
  const signature = "sha256=" + createHmac("sha256", "secret").update(raw).digest("hex");
  expect(verified("secret", raw, signature)).toBe(true);
  expect(verified("secret", Buffer.from('{"action":"deleted"}'), signature)).toBe(false);
  expect(verified("secret", raw, undefined)).toBe(false);
  expect(verified("secret", raw, "sha256=bad")).toBe(false);
});
it("accepts nested branch and output paths and rejects unsafe refs and prefixes", () => {
  const valid = {
    repo: "studio/website",
    branch: "release/next",
    pathPrefix: "dist/site/",
    exportProfile: "static",
  };
  for (const pathPrefix of ["", "/"]) {
    expect(SaveSettings.safeParse({ ...valid, pathPrefix }).success).toBe(false);
    expect(SaveSettings.parse({ ...valid, pathPrefix, confirmRoot: true }).pathPrefix).toBe("");
  }
  expect(Settings.parse(valid).pathPrefix).toBe("dist/site");
  for (const pathPrefix of ["/etc", "../dist", "dist/../site", "a\\b", ".git/config"])
    expect(Settings.safeParse({ ...valid, pathPrefix }).success).toBe(false);
  for (const branch of ["-bad", "../main", "feature//one", "ref.lock"])
    expect(Settings.safeParse({ ...valid, branch }).success).toBe(false);
});

it("reads rotated envelopes only while their key remains available", () => {
  const current = randomBytes(32),
    previous = randomBytes(32);
  const old = seal(previous, "grant", "old");
  expect(old.subarray(1, 5)).toEqual(createHash("sha256").update(previous).digest().subarray(0, 4));
  expect(unseal(current, "grant", old, previous)).toBe("old");
  expect(() => unseal(current, "grant", old)).toThrow();
  const fresh = seal(current, "grant", "new");
  expect(unseal(current, "grant", fresh)).toBe("new");
  expect(() => unseal(previous, "grant", fresh)).toThrow();
});

it("reads v1 credentials without a key id before and after rotation", () => {
  const key = randomBytes(32),
    nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from("grant"));
  const body = Buffer.concat([cipher.update(JSON.stringify("legacy")), cipher.final()]);
  const legacy = Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), body]);
  expect(unseal(key, "grant", legacy)).toBe("legacy");
  expect(unseal(randomBytes(32), "grant", legacy, key)).toBe("legacy");
  expect(() => unseal(randomBytes(32), "other", legacy, key)).toThrow();
});

const config = {
  API_URL: "https://studio.test/api",
  GITHUB_APP_ID: "123",
  GITHUB_APP_CLIENT_ID: "client",
  GITHUB_APP_CLIENT_SECRET: "secret",
  GITHUB_APP_SLUG: "app",
  GITHUB_APP_PRIVATE_KEY: "pem",
  GIT_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  GITHUB_APP_WEBHOOK_SECRET: "hook",
};
it.each([
  [undefined, undefined, "https://api.github.com"],
  ["https://github.com/", undefined, "https://api.github.com"],
  ["https://enterprise.test/", undefined, "https://enterprise.test/api/v3"],
  ["https://enterprise.test", "https://api.test/", "https://api.test"],
])("resolves REST requests for web %s and API %s", async (web, api, expected) => {
  const request = vi.fn(() => Promise.resolve(Response.json({ repositories: [] })));
  const app = github({ ...config, GITHUB_BASE_URL: web, GITHUB_API_URL: api }, request)!;
  await app.repositories("42", "user");
  expect(request).toHaveBeenCalledWith(
    expected + "/user/installations/42/repositories?per_page=100&page=1",
    expect.anything(),
  );
});

it("scopes tokens to one repository and requires push access only for writes", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const app = github(
    {
      ...config,
      GITHUB_API_URL: "https://github.test/",
      GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    },
    (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      requests.push({ url, init });
      return Promise.resolve(
        Response.json(
          url.endsWith("/access_tokens")
            ? { token: "installation", expires_at: new Date().toISOString() }
            : {
                repositories: [
                  {
                    id: 2,
                    full_name: "studio/site",
                    default_branch: "main",
                    permissions: { push: true },
                  },
                  {
                    id: 4,
                    full_name: "studio/private",
                    default_branch: "main",
                    permissions: { push: false, pull: true },
                  },
                ],
              },
        ),
      );
    },
  )!;
  expect(new URL(app.oauth("state", "verifier")).searchParams.get("redirect_uri")).toBe(
    "https://studio.test/api/git/github/callback",
  );
  await expect(app.issue("42", "studio/private", "user")).rejects.toMatchObject({
    code: "forbidden",
  });
  expect(requests).toHaveLength(1);
  await expect(app.issue("42", "studio/site", "user")).resolves.toMatchObject({
    token: "installation",
  });
  await app.issue("42", "studio/private", "user", { contents: "read" });
  expect(requests[4]?.init?.body).toBe(
    JSON.stringify({ repository_ids: [4], permissions: { contents: "read" } }),
  );
  expect(requests[2]).toMatchObject({
    url: "https://github.test/app/installations/42/access_tokens",
    init: {
      method: "POST",
      body: JSON.stringify({ repository_ids: [2], permissions: { contents: "write" } }),
    },
  });
});

it("claims signed deliveries once and rejects missing or malformed ids", async () => {
  const set = vi.fn().mockResolvedValueOnce("OK").mockResolvedValue(null);
  const transaction = vi.fn(),
    push = vi.fn(),
    del = vi.fn();
  const options = { ...config, GITHUB_APP_ID: "" };
  const module = await Test.createTestingModule({
    controllers: [ConnectionsController],
    providers: [
      GitConnections,
      { provide: CONFIG, useValue: options },
      { provide: REDIS, useValue: { set, del } },
      { provide: GitImportsService, useValue: { push } },
      { provide: DB, useValue: { transaction } },
      ...[ProjectsService, AuditService, RateLimiter].map((provide) => ({ provide, useValue: {} })),
    ],
  }).compile();
  const controller = module.get(ConnectionsController);
  const raw = Buffer.from('{"action":"deleted","installation":{"id":42}}');
  const signature =
    "sha256=" + createHmac("sha256", config.GITHUB_APP_WEBHOOK_SECRET).update(raw).digest("hex");
  const delivery = "38b6ab10-7440-11ee-95ec-37c78a9c8241";
  const send = (id?: string, sig = signature) =>
    controller.webhook(raw, sig, "installation", id).catch(toErrorResponse);
  expect(await send(delivery)).toMatchObject({ status: 503 });
  options.GITHUB_APP_ID = config.GITHUB_APP_ID;
  expect(await send()).toMatchObject({ status: 400 });
  expect(await send("invalid")).toMatchObject({ status: 400 });
  expect(await send(delivery, "invalid")).toMatchObject({ status: 403 });
  expect(set).not.toHaveBeenCalled();
  expect(await send(delivery)).toBeUndefined();
  expect(await send(delivery)).toBeUndefined();
  expect(set).toHaveBeenCalledWith("git:delivery:" + delivery, "1", "EX", 86400, "NX");
  expect(set).toHaveBeenCalledTimes(2);
  expect(transaction).toHaveBeenCalledTimes(1);
  const body = Buffer.from(
    JSON.stringify({ ref: "refs/heads/main", repository: { full_name: "acme/ui" } }),
  );
  const sig =
    "sha256=" + createHmac("sha256", config.GITHUB_APP_WEBHOOK_SECRET).update(body).digest("hex");
  const deliver = (event: string) => controller.webhook(body, sig, event, delivery);
  set.mockResolvedValueOnce("OK").mockResolvedValueOnce("OK").mockResolvedValueOnce("OK");
  await deliver("ping");
  await deliver("issues");
  expect(push).not.toHaveBeenCalled();
  await deliver("push");
  await deliver("push");
  expect(push).toHaveBeenCalledExactlyOnceWith("acme/ui", "refs/heads/main");
  set.mockResolvedValueOnce("OK");
  push.mockRejectedValueOnce(new Error("queue"));
  await expect(deliver("push")).rejects.toThrow("queue");
  expect(del).toHaveBeenCalledWith("git:delivery:" + delivery);
  await module.close();
});

it("pins merged PR folder history to the merge SHA and skips lookup for the root", async () => {
  const merge = "a".repeat(40),
    folder = "b".repeat(40);
  const fetchFn = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ token: "test", expires_at: "2030-01-01T00:00:00Z" }))
    .mockResolvedValueOnce(Response.json([{ sha: folder }]));
  const app = github(
    {
      ...config,
      GITHUB_API_URL: "https://github.test",
      GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    },
    fetchFn,
  )!;
  expect(await app.folderCommit("42", "org/site", merge, "")).toBe(merge);
  expect(fetchFn).not.toHaveBeenCalled();
  expect(await app.folderCommit("42", "org/site", merge, "dist")).toBe(folder);
  expect(fetchFn.mock.calls[1]?.[0]).toBe(
    "https://github.test/repos/org/site/commits?sha=" + merge + "&path=dist&per_page=1",
  );
});

it("keeps the newer merge baseline when an older PR is delivered last", async () => {
  const older = "a".repeat(40),
    newer = "b".repeat(40);
  let last: string | null = null;
  const set = vi.fn(({ lastSyncedSha }: { lastSyncedSha: string }) => ({
    where: () => {
      last = lastSyncedSha;
    },
  }));
  const db = {
    select: () => ({
      from: () => ({ innerJoin: () => ({ where: () => [{ id: "git", path: "", last }] }) }),
    }),
    update: () => ({ set }),
  };
  const module = await Test.createTestingModule({
    controllers: [ConnectionsController],
    providers: [
      GitConnections,
      {
        provide: CONFIG,
        useValue: {
          ...config,
          GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
            .privateKey.export({ type: "pkcs8", format: "pem" })
            .toString(),
        },
      },
      { provide: REDIS, useValue: { set: () => "OK" } },
      { provide: DB, useValue: db },
      ...[GitImportsService, ProjectsService, AuditService, RateLimiter].map((provide) => ({
        provide,
        useValue: {},
      })),
    ],
  }).compile();
  const controller = module.get(ConnectionsController);
  const deliver = async (number: number, merge: string) => {
    const raw = Buffer.from(
      JSON.stringify({
        action: "closed",
        installation: { id: 42 },
        repository: { full_name: "org/site" },
        pull_request: {
          number,
          merged: true,
          merge_commit_sha: merge,
          head: { ref: "virta/release", sha: "c".repeat(40) },
          base: { ref: "main" },
        },
      }),
    );
    const signature = "sha256=" + createHmac("sha256", "hook").update(raw).digest("hex");
    await controller.webhook(raw, signature, "pull_request", crypto.randomUUID());
  };
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ token: "test", expires_at: "2030-01-01T00:00:00Z" }))
    .mockResolvedValueOnce(Response.json({ status: "behind" }));
  try {
    await deliver(2, newer);
    await deliver(1, older);
    expect(request.mock.calls[1]?.[0]).toBe(
      "https://api.github.com/repos/org/site/compare/" + newer + "..." + older + "?per_page=1",
    );
    expect(last).toBe(newer);
    expect(set).toHaveBeenCalledTimes(1);
    request
      .mockResolvedValueOnce(Response.json({ token: "test", expires_at: "2030-01-01T00:00:00Z" }))
      .mockResolvedValueOnce(Response.json({ status: "ahead" }));
    const descendant = "d".repeat(40);
    await deliver(3, descendant);
    expect(last).toBe(descendant);
  } finally {
    request.mockRestore();
    await module.close();
  }
});
