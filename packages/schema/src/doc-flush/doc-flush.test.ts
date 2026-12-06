import { describe, expect, it } from "vitest";
import { docFlushKeys, parseDocFlushReply, parseDocFlushRequest } from ".";

const REQUEST_ID = "6f9619ff-8b86-4011-b42d-00c04fc96401";
const INSTANCE_ID = "1b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const DOC_ID = "0b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";

describe("doc flush messages", () => {
  it("parses valid requests and replies", () => {
    expect(parseDocFlushRequest(JSON.stringify({ requestId: REQUEST_ID, docId: DOC_ID }))).toEqual({
      requestId: REQUEST_ID,
      docId: DOC_ID,
    });
    for (const status of ["flushed", "not_loaded", "failed"] as const) {
      const reply = { requestId: REQUEST_ID, instanceId: INSTANCE_ID, status };
      expect(parseDocFlushReply(JSON.stringify(reply))).toEqual(reply);
    }
  });

  it("ignores malformed messages", () => {
    expect(parseDocFlushRequest("{nope")).toBeNull();
    expect(parseDocFlushRequest(JSON.stringify({ requestId: REQUEST_ID, docId: "x" }))).toBeNull();
    expect(
      parseDocFlushReply(
        JSON.stringify({ requestId: REQUEST_ID, instanceId: INSTANCE_ID, status: "done" }),
      ),
    ).toBeNull();
    expect(
      parseDocFlushReply(JSON.stringify({ requestId: REQUEST_ID, status: "flushed" })),
    ).toBeNull();
  });

  it("scopes channels and keys with the deployment prefix", () => {
    const keys = docFlushKeys("tenant-a:");
    expect(keys.requests).toBe("tenant-a:doc-flush:requests");
    expect(keys.replies).toBe("tenant-a:doc-flush:replies");
    expect(keys.holders(DOC_ID)).toBe(`tenant-a:doc-flush:holders:${DOC_ID}`);
    expect(keys.instance(INSTANCE_ID)).toBe(`tenant-a:doc-flush:instance:${INSTANCE_ID}`);
    expect(docFlushKeys("tenant-b:").requests).not.toBe(keys.requests);
  });
});
