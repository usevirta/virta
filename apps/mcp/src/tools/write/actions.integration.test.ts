import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startReadHarness, TOKENS, type ReadHarness } from "../../testing/read-harness";

describe("session-bound comment and version actions", () => {
  let harness: ReadHarness;
  const download = randomUUID(),
    push = randomUUID();
  const threadId = randomUUID(),
    versionId = randomUUID();
  beforeAll(async () => {
    harness = await startReadHarness(7, (input, init) => {
      expect(new Headers(init?.headers).get("authorization")).toMatch(/^Bearer [\w-]{43}$/);
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = url.split("/").at(-1);
      if (path === "export.run") return Promise.resolve(Response.json({ id: download }));
      if (path === "git.push") return Promise.resolve(Response.json({ id: push }));
      if (path === "export.status" || path === "git.status") {
        const git = path === "git.status";
        expect(init?.body).toBe(JSON.stringify({ jobId: git ? push : download }));
        return Promise.resolve(
          Response.json({
            status: "succeeded",
            url: git ? "https://github.test/org/site/pull/42" : "https://storage.test/archive.zip",
            ...(git ? { number: 42 } : {}),
          }),
        );
      }
      if (path === "version.create") return Promise.resolve(Response.json({ id: versionId }));
      if (path === "comment.resolve")
        return Promise.resolve(Response.json({ id: threadId, status: "resolved" }));
      return Promise.resolve(
        Response.json({
          id: threadId,
          comment: { id: randomUUID(), authorKind: "agent", authorId: harness.seeded.user },
        }),
      );
    });
  }, 120000);
  afterAll(async () => {
    await harness.close();
  });
  it("returns a temporary download and PR through the session-bound job API", async () => {
    const client = await harness.connect(TOKENS.publisher),
      projectId = harness.seeded.project;
    for (const profile of ["static", "vite", "agent"]) {
      const result = await client.callTool({
        name: "export.run",
        arguments: { projectId, profile, versionId, options: { keepVids: true } },
      });
      expect(result.structuredContent).toMatchObject({
        jobId: download,
        downloadUrl: "https://storage.test/archive.zip",
      });
    }
    const result = await client.callTool({
      name: "git.push",
      arguments: {
        projectId,
        versionId,
        expected: {
          repo: "org/site",
          branch: "main",
          pathPrefix: "dist",
          exportProfile: "static",
          autoSync: false,
        },
        openPullRequest: true,
      },
    });
    expect(result.structuredContent).toMatchObject({
      jobId: push,
      prUrl: "https://github.test/org/site/pull/42",
      number: 42,
    });
    const reader = await harness.connect(TOKENS.reader);
    for (const name of ["export.run", "git.push"])
      expect(
        (await reader.callTool({ name, arguments: { projectId, jobId: push } })).structuredContent,
      ).toMatchObject({ code: "forbidden" });
  });
  it("registers strict action inputs and returns the created ids", async () => {
    const client = await harness.connect(TOKENS.editor);
    const { project: projectId, board: boardId, user } = harness.seeded;
    const call = async (name: string, input: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: { projectId, ...input } })).structuredContent;
    const body = { nodes: [{ type: "text", text: "Review" }] };
    expect(
      await call("comment.create", { anchor: { kind: "board", boardId, x: 1, y: 2 }, body }),
    ).toMatchObject({ threadId, authorKind: "agent", authorId: user });
    expect(await call("comment.reply", { threadId, body })).toMatchObject({
      threadId,
      authorKind: "agent",
      authorId: user,
    });
    expect(await call("comment.resolve", { threadId })).toEqual({ threadId, status: "resolved" });
    expect(await call("version.create", { name: "First", description: "Review" })).toEqual({
      versionId,
    });
  });
});
