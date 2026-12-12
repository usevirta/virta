import { expect, it, vi } from "vitest";
import {
  checkTree,
  dockerArgs,
  installCommand,
  buildCommand,
  scrubLog,
  readCommit,
} from "./git-runner";

const source = {
  kind: "git",
  repo: "https://github.com/example/ui",
  ref: "main",
  entry: "dist/ui.js",
  build: "none",
} as const;
const commit = "a".repeat(40);
const git = (args: string[]) =>
  Promise.resolve(
    Buffer.from(
      args[0] === "rev-parse"
        ? commit
        : args[0] === "ls-tree"
          ? "100644 blob abc\tpackage-lock.json\0"
          : args.join(" "),
    ),
  );
const runner = { build: vi.fn(() => Promise.resolve({ esm: Buffer.from("export {}") })) };

it("reads exactly the committed blob without invoking the build runner", async () => {
  const result = await readCommit(git, source, null, runner);
  expect(result.bundle?.esm.toString()).toBe("cat-file blob " + commit + ":dist/ui.js");
  expect(runner.build).not.toHaveBeenCalled();
});
it("sends a commit archive to the runner once and skips a cached commit", async () => {
  const vite = { ...source, build: "vite" as const };
  await readCommit(git, vite, null, runner);
  expect(await readCommit(git, vite, commit, runner)).toEqual({ commit });
  expect(runner.build).toHaveBeenCalledExactlyOnceWith(
    Buffer.from("archive --format=tar " + commit),
    source.entry,
    undefined,
  );
});

it("requires a root lockfile and rejects links", () => {
  expect(() => checkTree("100644 blob abc\tsub/package-lock.json\0")).toThrow("package-lock.json");
  expect(() => checkTree("120000 blob abc\tlink\0")).toThrow("Symlinks");
});
it("redacts diagnostic secrets and bounds UTF-8 bytes", () => {
  const value = scrubLog(
    "ok\nAuthorization: Bearer abc\npassword=hidden\nhttps://user:pass@github.com\nghs_abc123\n" +
      "😃".repeat(20000),
  );
  expect(value).toContain("ok");
  expect(value).not.toMatch(/abc|hidden|user:pass|ghs_/);
  expect(Buffer.byteLength(value)).toBeLessThanOrEqual(65536);
  expect(Buffer.byteLength(value)).toBeGreaterThan(65530);
});
it("runs a restricted install before an offline build", () => {
  const install = dockerArgs("deps", "install", installCommand);
  const build = dockerArgs("vite", "build", buildCommand);
  for (const args of [install, build]) {
    expect(args).toEqual(
      expect.arrayContaining([
        "--init",
        "--read-only",
        "--cap-drop=ALL",
        "--user=1000:1000",
        "--memory=512m",
        "--pids-limit=96",
        "--cpus=1",
        "--security-opt=no-new-privileges",
        expect.stringContaining("noexec"),
        expect.stringMatching(/^fsize=/),
        expect.stringMatching(/^nofile=/),
      ]),
    );
  }
  expect(install).toContain("--network=virta-git-egress");
  expect(install.join(" ")).toContain("npm ci --ignore-scripts");
  expect(build).toContain("--network=none");
  expect(build.join(" ")).toContain("node /opt/builder/build.mjs");
});
