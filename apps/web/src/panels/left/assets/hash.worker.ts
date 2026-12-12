import { z } from "zod";
import { Sha256 } from "./sha256";

/**
 * Hashes a file off the main thread, one chunk in memory at a time, so a large video neither
 * freezes the editor nor is held whole. Reports progress after each chunk; the caller cancels
 * by terminating the worker.
 */
const CHUNK_BYTES = 4 * 1024 * 1024;

const Request = z.object({ file: z.instanceof(Blob) });

export type HashWorkerMessage =
  | { type: "progress"; fraction: number }
  | { type: "done"; sha256: string }
  | { type: "error"; message: string };

const post = (message: HashWorkerMessage) => {
  self.postMessage(message);
};

self.onmessage = (event: MessageEvent<unknown>) => {
  const request = Request.safeParse(event.data);
  if (!request.success) return;
  const { file } = request.data;
  const hash = new Sha256();
  const run = async () => {
    for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
      const chunk = await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer();
      hash.update(new Uint8Array(chunk));
      post({ type: "progress", fraction: Math.min(1, (offset + chunk.byteLength) / file.size) });
    }
    post({ type: "done", sha256: hash.hex() });
  };
  run().catch((error: unknown) => {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  });
};
