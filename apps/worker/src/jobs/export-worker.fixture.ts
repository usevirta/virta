import { unzipSync } from "fflate";
import { vi } from "vitest";
import { runExportJob } from "./export";
import { git, head, mockGithub } from "./git-sync.fixture";
import type { Db } from "@virta/schema/db";
import type { ExportJobPayload } from "@virta/schema/queues";

export async function processExport(db: Db, payload: ExportJobPayload, external: boolean) {
  const files: string[] = [];
  const { fetchFn } = mockGithub(external ? head : null);
  vi.stubGlobal("fetch", fetchFn);
  try {
    await runExportJob(
      db,
      {
        get: () => Promise.resolve(undefined),
        put: (_key, bytes) => {
          if (typeof bytes === "string") throw new Error("Expected ZIP");
          files.push(...Object.keys(unzipSync(bytes)));
          return Promise.resolve();
        },
      },
      payload,
      {
        git,
        origin: "https://render.test",
        signingKey: () => ({ kid: "test", secret: "a".repeat(64) }),
      },
    );
    return files;
  } finally {
    vi.unstubAllGlobals();
  }
}
