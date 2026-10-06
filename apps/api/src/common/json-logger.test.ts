import { describe, expect, it } from "vitest";
import { JsonLogger } from "./json-logger";

describe("JsonLogger", () => {
  it("writes one JSON object per line with level, time and context", () => {
    const out: string[] = [];
    const logger = new JsonLogger(
      "info",
      (l) => out.push(l),
      () => undefined,
    );
    logger.log("hello", "Ctx");
    logger.log({ msg: "request completed", requestId: "r1" });
    expect(JSON.parse(out[0] ?? "")).toMatchObject({ level: "info", msg: "hello", context: "Ctx" });
    expect(JSON.parse(out[1] ?? "")).toMatchObject({ requestId: "r1" });
  });

  it("filters below the minimum level and routes errors to stderr", () => {
    const out: string[] = [];
    const err: string[] = [];
    const logger = new JsonLogger(
      "warn",
      (l) => out.push(l),
      (l) => err.push(l),
    );
    logger.log("skip");
    logger.debug("skip");
    logger.error("bad");
    expect(out).toEqual([]);
    expect(JSON.parse(err[0] ?? "")).toMatchObject({ level: "error", msg: "bad" });
  });
});
