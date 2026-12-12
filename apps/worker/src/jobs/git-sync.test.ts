import { installationClient } from "@virta/schema/github-app";
import { expect, it } from "vitest";
import { ExternalChanges, prepareCommit } from "./git-sync";
import { commit, folder, git, head, mockGithub, parent, root } from "./git-sync.fixture";

const settings = {
  connectionId: "id",
  actorId: "user",
  message: "Release",
  repo: "org/site",
  branch: "main",
  pathPrefix: "dist",
  pullRequest: false,
};
const author = { name: "Editor", email: "editor@example.test" };
const files = new Map<string, string | Uint8Array>([
  ["index.html", "Site"],
  ["asset.png", new Uint8Array([0, 255])],
]);
function run(
  mock: ReturnType<typeof mockGithub>,
  last: string | null,
  changes: Partial<typeof settings> = {},
) {
  return prepareCommit(
    installationClient(git, mock.fetchFn),
    "12",
    { ...settings, ...changes },
    last,
    author,
    files,
    "12345678-9999",
  ).then((publish) => publish());
}
it("allows unrelated commits, grafts one complete tree and fast-forwards only", async () => {
  const last = "f".repeat(40);
  const mock = mockGithub(last);
  await expect(run(mock, last)).resolves.toMatchObject({ gitSync: { sha: commit } });
  expect(mock.calls.map((c) => c.path)).toContain("/commits?sha=" + head + "&path=dist&per_page=1");
  expect(mock.calls.filter((c) => c.path === "/git/trees").map((c) => c.body)).toEqual([
    {
      tree: [
        { type: "blob", mode: "100644", path: "index.html", content: "Site" },
        { type: "blob", mode: "100644", path: "asset.png", sha: "1".repeat(40) },
      ],
    },
    { base_tree: parent, tree: [{ path: "dist", type: "tree", mode: "040000", sha: folder }] },
  ]);
  expect(mock.calls.at(-2)?.path).toBe("/git/ref/heads/main");
  expect(mock.calls.at(-1)).toEqual({
    method: "PATCH",
    path: "/git/refs/heads/main",
    body: { sha: commit, force: false },
  });
  expect(mock.calls.find((c) => c.path === "/git/commits")?.body).toEqual({
    tree: root,
    parents: [head],
    message: "Release",
    author,
  });
});
it.each([null, "f".repeat(40)])(
  "protects existing folder history with baseline %s",
  async (last) => {
    const mock = mockGithub(head);
    await expect(run(mock, last)).rejects.toBeInstanceOf(ExternalChanges);
    expect(mock.calls.at(-1)?.path).toContain("/commits?");
  },
);
it("blocks a branch movement during upload", async () => {
  const mock = mockGithub(null, true);
  await expect(run(mock, null)).rejects.toBeInstanceOf(ExternalChanges);
  expect(mock.calls.some((c) => c.method === "PATCH")).toBe(false);
});
it("protects the entire repository when the prefix is empty", async () => {
  await expect(run(mockGithub(), null, { pathPrefix: "" })).rejects.toBeInstanceOf(ExternalChanges);
});
it("requests PR permission only for pull requests and leaves the base ref alone", async () => {
  const mock = mockGithub(head);
  await expect(run(mock, null, { pullRequest: true })).resolves.toMatchObject({
    gitSync: { number: 42 },
  });
  expect(mock.calls[0]?.body).toEqual({
    repositories: ["site"],
    permissions: { contents: "write", pull_requests: "write" },
  });
  expect(mock.calls.at(-1)?.body).toMatchObject({
    base: "main",
    head: expect.stringMatching(/^virta\/\d{4}-\d{2}-\d{2}-/) as unknown,
  });
  expect(mock.calls.some((c) => c.method === "PATCH")).toBe(false);
});
