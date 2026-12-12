import { expect, it } from "vitest";
import { GitSource, GitImportPatch, repoName } from "./git-import";
it("accepts only GitHub sources with relative entries and plain refs", () => {
  const valid = {
    kind: "git",
    repo: "https://github.com/acme/ui.git",
    entry: "src/index.ts",
    build: "vite",
    ref: "release/1",
  };
  expect(GitSource.parse(valid)).toEqual(valid);
  expect(repoName(valid.repo)).toBe("acme/ui");
  for (const patch of [
    {},
    { repo: valid.repo },
    { token: "pat" },
    { entry: "../index.js" },
    { ref: "bad//ref" },
  ])
    expect(GitImportPatch.safeParse(patch).success).toBe(false);
  expect(GitImportPatch.parse({ entry: "start.ts" })).toEqual({ entry: "start.ts" });
  for (const patch of [
    { repo: "https://user@github.com/acme/ui" },
    { token: "pat" },
    { repo: "file:///app" },
    { ref: "--all" },
    { entry: "../index.js" },
    { entry: "/index.js" },
  ]) {
    expect(GitSource.safeParse({ ...valid, ...patch }).success).toBe(false);
  }
});
