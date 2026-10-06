import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { QUEUE_NAMES, COMPACT_DOC_JOB_OPTIONS, compactDocJobId } from "@virta/schema/queues";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCompactDocWorker, stopWorker } from "./queues";

const root = resolve(import.meta.dirname, "../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const redisUrl = (() => {
  const url = new URL(process.env["REDIS_URL"] ?? "");
  url.pathname = "/14";
  return url.toString();
})();

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("worker lifecycle", () => {
  const cleanup: (() => Promise<unknown>)[] = [];
  const flush = new Redis(redisUrl);

  beforeAll(async () => {
    await flush.flushdb();
  });
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
    await flush.flushdb();
  });

  async function addJob(docId: string) {
    const queue = new Queue(QUEUE_NAMES.compactDoc, { connection: new Redis(redisUrl) });
    cleanup.push(() => queue.close());
    await queue.add(
      "compact",
      { docId },
      { ...COMPACT_DOC_JOB_OPTIONS, jobId: compactDocJobId(docId) },
    );
    return queue;
  }

  it("drains an active job before closing", async () => {
    let started = false;
    let finished = false;
    const worker = createCompactDocWorker({
      connection: new Redis(redisUrl, { maxRetriesPerRequest: null }),
      handle: async () => {
        started = true;
        await new Promise((r) => setTimeout(r, 600));
        finished = true;
      },
      concurrency: 1,
      log: () => undefined,
    });
    cleanup.push(() => worker.close(true));
    await addJob(randomUUID());
    await waitFor(() => started, "job start");

    const drained = await stopWorker(worker, 10_000);

    expect(drained).toBe(true);
    expect(finished).toBe(true);
  });

  it("gives up on a job that outlives the shutdown timeout", async () => {
    let started = false;
    const worker = createCompactDocWorker({
      connection: new Redis(redisUrl, { maxRetriesPerRequest: null }),
      handle: async () => {
        started = true;
        await new Promise((r) => setTimeout(r, 5000));
      },
      concurrency: 1,
      log: () => undefined,
    });
    await addJob(randomUUID());
    await waitFor(() => started, "job start");

    const startedAt = Date.now();
    expect(await stopWorker(worker, 200)).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(3000);
  });

  it("fails a job whose payload is invalid", async () => {
    const failures: unknown[] = [];
    const worker = createCompactDocWorker({
      connection: new Redis(redisUrl, { maxRetriesPerRequest: null }),
      handle: () => Promise.resolve(),
      concurrency: 1,
      log: (entry) => {
        if (entry.level === "error") failures.push(entry);
      },
    });
    cleanup.push(() => worker.close());
    const queue = new Queue(QUEUE_NAMES.compactDoc, { connection: new Redis(redisUrl) });
    cleanup.push(() => queue.close());
    await queue.add("compact", { docId: "not-a-uuid" }, { attempts: 1 });
    await waitFor(() => failures.length === 1, "failed job");
  });

  it("the worker process stays healthy and exits 0 on SIGTERM", async () => {
    const port = 31_040 + Math.floor(Math.random() * 500);
    const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
      cwd: resolve(import.meta.dirname, ".."),
      env: {
        ...process.env,
        NODE_ENV: "test",
        REDIS_URL: redisUrl,
        WORKER_PORT: String(port),
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    cleanup.push(async () => {
      child.kill("SIGKILL");
      await exited;
    });

    await waitFor(async () => {
      try {
        return (await fetch(`http://127.0.0.1:${port}/health`)).ok;
      } catch {
        return false;
      }
    }, `health endpoint (${stderr})`);

    child.kill("SIGTERM");
    expect(await exited).toBe(0);
  });
});
