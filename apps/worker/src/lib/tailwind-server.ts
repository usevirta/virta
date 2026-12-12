import { Worker } from "node:worker_threads";
import { MAX_TAILWIND_SOURCE_BYTES } from "@virta/schema";

export class TailwindLimitError extends Error {
  override name = "TailwindLimitError";
}

export async function compileTailwind(
  config: string,
  classes: readonly string[],
  timeoutMs = 15_000,
): Promise<string> {
  if (Buffer.byteLength(config) > MAX_TAILWIND_SOURCE_BYTES)
    throw new TailwindLimitError("Tailwind source exceeds 64 KiB");
  if (classes.length > 20_000) throw new TailwindLimitError("Tailwind input exceeds 20000 classes");
  const deadline = Math.min(timeoutMs, 15_000);
  const entry = import.meta.url.endsWith(".ts") ? "./tailwind-worker.ts" : "./tailwind-worker.mjs";
  const worker = new Worker(new URL(entry, import.meta.url), { workerData: { config, classes } });
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new TailwindLimitError(`Tailwind compilation timed out after ${deadline} ms`));
    }, deadline);
    worker.once("error", reject);
    worker.once("exit", (code) =>
      reject(new Error(`Tailwind worker exited before returning CSS (${code})`)),
    );
    worker.once("message", (css: string | null) => {
      if (css === null) reject(new TailwindLimitError("Tailwind output exceeds 2 MiB"));
      else resolve(css);
    });
    worker.once("exit", () => clearTimeout(timer));
  }).finally(() => worker.terminate());
}
