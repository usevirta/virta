import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createServer } from "./server";

describe("health endpoint", () => {
  function request(url: string) {
    const req = new IncomingMessage(new Socket());
    req.url = url;
    req.method = "GET";
    const res = new ServerResponse(req);
    const end = vi.spyOn(res, "end");
    createServer().emit("request", req, res);
    expect(res.writableEnded).toBe(true);
    return { status: res.statusCode, body: String(end.mock.calls[0]?.[0]) };
  }

  it("answers 200 on /health", () => {
    const res = request("/health");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: "ok" });
  });

  it("answers 404 elsewhere", () => {
    expect(request("/nope").status).toBe(404);
  });
});
