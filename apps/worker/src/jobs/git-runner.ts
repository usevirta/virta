import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, readdir, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { GitSource } from "@virta/schema/git-import";
import { z } from "zod";

const CHECKOUT_LIMIT = 200 * 1024 * 1024;
const LOG_LIMIT = 64 * 1024;
type Log = (message: string) => void;
export function scrubLog(message: string) {
  const clean = stripVTControlCharacters(message)
    .replaceAll("\0", "")
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,
      "[redacted]",
    )
    .replace(/(https?:\/\/)[^\s/]+@/gi, "$1[redacted]@")
    .replace(
      /(?:authorization|cookie|password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|_auth)["']?\s*[:=]\s*[^\r\n]*/gi,
      "[redacted]",
    )
    .replace(
      /(?:bearer|basic)\s+\S+|(?:gh[pousr]_|github_pat_|npm_|sk-|AKIA)[\w-]+|[a-z0-9_+./=-]{32,}/gi,
      "[redacted]",
    );
  return Buffer.from(clean).subarray(0, LOG_LIMIT).toString().replace(/�$/, "");
}
async function checkSize(dir: string, budget = CHECKOUT_LIMIT) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    budget = entry.isDirectory()
      ? await checkSize(path, budget)
      : budget - (await lstat(path)).size;
    if (budget < 0) throw new Error("Checkout exceeds 200 MiB");
  }
  return budget;
}
export function checkTree(tree: string) {
  let locked = false;
  for (const item of tree.split("\0")) {
    if (item.startsWith("120000 ")) throw new Error("Symlinks are not allowed in Git imports");
    if (item.slice(item.indexOf("\t") + 1) === "package-lock.json") locked = true;
  }
  if (!locked) throw new Error("Vite imports require package-lock.json at the repository root");
}
export type Bundle = { esm: Buffer; css?: Buffer };
export interface BuildRunner {
  build(archive: Buffer, entry: string, log?: Log): Promise<Bundle>;
}

const MAX_BYTES = 8 * 1024 * 1024;
const encoded = z.base64().max(Math.ceil(MAX_BYTES / 3) * 4);
const result = z.strictObject({ esm: encoded, css: encoded.optional() });

function execute(
  file: string,
  args: string[],
  options: {
    cwd?: string;
    env: NodeJS.ProcessEnv;
    input?: Buffer;
    log?: Log;
    maxBuffer?: number;
  },
) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      timeout: 90000,
      killSignal: "SIGKILL",
    });
    const output: Buffer[] = [];
    const diagnostics: Buffer[] = [];
    let size = 0,
      logged = 0;
    const limit = options.maxBuffer ?? MAX_BYTES;
    const failure = new Error(
      file === "git" ? "Git fetch or entry read failed" : "Isolated build failed",
    );
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) child.kill("SIGKILL");
      else output.push(chunk);
    });
    // Drain both streams even after the diagnostic limit to avoid blocking the container.
    child.stderr.on("data", (chunk: Buffer) => {
      if (!options.log || logged >= LOG_LIMIT) return;
      diagnostics.push(chunk.subarray(0, LOG_LIMIT - logged));
      logged += chunk.length;
    });
    child.on("error", () => reject(failure));
    child.on("close", (code) => {
      if (diagnostics.length) options.log?.(Buffer.concat(diagnostics).toString());
      if (code !== 0 || size > limit) reject(failure);
      else resolve(Buffer.concat(output, size));
    });
    child.stdin.on("error", () => child.kill("SIGKILL"));
    child.stdin.end(options.input);
  });
}

type Stage = "install" | "build";
export function dockerArgs(name: string, stage: Stage, command: string[]) {
  return [
    "run",
    "--rm",
    "-i",
    "--pull=never",
    "--name",
    name,
    "--init",
    "--ulimit",
    "fsize=67108864:67108864",
    "--ulimit",
    "nofile=1024:1024",
    stage === "install" ? "--network=virta-git-egress" : "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--user=1000:1000",
    "--cpus=1",
    "--memory=512m",
    "--memory-swap=512m",
    "--pids-limit=96",
    "--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=384m",
    "--workdir=/tmp",
    "virta-git-vite:2",
    ...command,
  ];
}

export async function isolatedDocker(
  command: string[],
  input?: Buffer,
  stage: Stage = "build",
  log?: Log,
) {
  const { PATH, HOME, DOCKER_HOST } = process.env;
  const env = { PATH, HOME, DOCKER_HOST };
  const name = "virta-build-" + randomUUID();
  try {
    return await execute("docker", dockerArgs(name, stage, command), {
      env,
      input,
      log,
      maxBuffer: stage === "install" ? CHECKOUT_LIMIT : 24 * 1024 * 1024,
    });
  } catch (error) {
    await execute("docker", ["rm", "-f", name], { env }).catch(() => undefined);
    throw error;
  }
}

// Reserve stdout for the archive or result. Both tools send their diagnostics to stderr.
export const installCommand = [
  "sh",
  "-ec",
  `
mkdir deps && cd deps
tar --ignore-zeros -xf - package.json package-lock.json
npm ci --ignore-scripts --no-bin-links --no-audit --no-fund --cache=/tmp/cache >&2
mkdir -p node_modules
test -z "$(find node_modules -type l -print -quit)"
tar -cf - node_modules
`,
];
export const buildCommand = [
  "sh",
  "-ec",
  `
mkdir source && cd source
tar --ignore-zeros -xf -
node /opt/builder/build.mjs "$1" >&2
cat /tmp/result.json
`,
  "build",
];
export const dockerRunner: BuildRunner = {
  async build(archive, entry, log) {
    const modules = await isolatedDocker(installCommand, archive, "install", log);
    const output = await isolatedDocker(
      [...buildCommand, entry],
      Buffer.concat([archive, modules]),
      "build",
      log,
    );
    const parsed = result.parse(JSON.parse(output.toString("utf8")));
    return {
      esm: Buffer.from(parsed.esm, "base64"),
      css: parsed.css ? Buffer.from(parsed.css, "base64") : undefined,
    };
  },
};

export type Checkout = (
  source: GitSource,
  token: string | undefined,
  cached: string | null,
  runner: BuildRunner,
  log?: Log,
) => Promise<{ commit: string; bundle?: Bundle }>;

// A bare shallow fetch never checks out links, runs project scripts or initializes submodules.
// The token exists only in the Git subprocess environment. Only tracked files reach Docker.
export const checkout: Checkout = async (input, token, cached, runner, log) => {
  const source = GitSource.parse(input);
  const cwd = await mkdtemp(join(tmpdir(), "virta-git-"));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env["PATH"],
    HOME: cwd,
    GIT_NO_LAZY_FETCH: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https",
  };
  const git = (args: string[], maxBuffer?: number) => execute("git", args, { cwd, env, maxBuffer });
  try {
    await git(["init", "--bare", "--template=", "."]);
    if (token) {
      env["GIT_CONFIG_COUNT"] = "1";
      env["GIT_CONFIG_KEY_0"] = "http.extraHeader";
      env["GIT_CONFIG_VALUE_0"] =
        "Authorization: Basic " + Buffer.from("x-access-token:" + token).toString("base64");
    }
    await git([
      "-c",
      "http.followRedirects=false",
      "fetch",
      "--no-tags",
      "--depth=1",
      "--filter=blob:limit=8m",
      "--no-recurse-submodules",
      "--",
      source.repo,
      source.ref,
    ]);
    delete env["GIT_CONFIG_VALUE_0"];
    delete env["GIT_CONFIG_COUNT"];
    await checkSize(cwd).catch((error) => {
      log?.("Checkout exceeds 200 MiB");
      throw error;
    });
    return await readCommit(git, source, cached, runner, log);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
};

export async function readCommit(
  git: (args: string[], maxBuffer?: number) => Promise<Buffer>,
  source: GitSource,
  cached: string | null,
  runner: BuildRunner,
  log?: Log,
) {
  const commit = z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .parse((await git(["rev-parse", "FETCH_HEAD^{commit}"])).toString().trim());
  if (commit === cached) return { commit };
  if (source.build === "none")
    return {
      commit,
      bundle: { esm: await git(["cat-file", "blob", commit + ":" + source.entry]) },
    };
  const tree = await git(["ls-tree", "-rz", commit]);
  try {
    checkTree(tree.toString());
  } catch (error) {
    if (error instanceof Error) log?.(error.message);
    throw error;
  }
  const archive = await git(["archive", "--format=tar", commit], CHECKOUT_LIMIT);
  return { commit, bundle: await runner.build(archive, source.entry, log) };
}
