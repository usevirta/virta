import { DocId } from "@virta/schema";
import { describe, expect, it, vi } from "vitest";
import { pageSourcesApi } from "./page-sources-api";

const PROJECT_ID = "6f1c1b7e-3c55-4a8e-9a43-1b2f0f6f1a10";

describe("pageSourcesApi", () => {
  it("posts to the page routes and returns the new doc id", async () => {
    const sourceDocId = crypto.randomUUID();
    const json = vi.fn(() => Promise.resolve({ sourceDocId }));
    const api = pageSourcesApi({ json } as never);
    await expect(api.create(PROJECT_ID)).resolves.toBe(sourceDocId);
    await expect(api.duplicate(PROJECT_ID, DocId.parse(sourceDocId))).resolves.toBe(sourceDocId);
    expect(json.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([
      ["POST", `/projects/${PROJECT_ID}/pages`],
      ["POST", `/projects/${PROJECT_ID}/pages/${sourceDocId}/duplicate`],
    ]);
  });
});
