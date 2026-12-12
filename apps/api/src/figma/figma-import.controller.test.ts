import "reflect-metadata";
import { EventEmitter } from "node:events";
import { Logger, type ArgumentsHost } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DomainExceptionFilter, toErrorResponse } from "../common/errors";
import { RequestContextMiddleware } from "../common/request-context";
import { ProjectsService } from "../projects/projects.service";
import { FigmaImportController, ImportBody } from "./figma-import.controller";
import type { Db } from "@virta/schema/db";
import type { Request, Response as ExpressResponse } from "express";

const secret = "test-personal-access-token";
const file = "https://www.figma.com/design/Example123/My-file?node-id=0-1";
const body = { token: secret, file };
const payload = { meta: { variableCollections: {}, variables: {} } };

function setup(role = "editor") {
  const write = vi.fn();
  const where = vi
    .fn()
    .mockResolvedValueOnce([{ createdAt: new Date(), workspaceId: "workspace" }])
    .mockResolvedValueOnce([{ role }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: "doc" }]);
  const db = {
    select: () => ({ from: () => ({ where }) }),
    insert: write,
    update: write,
    delete: write,
    transaction: write,
  };
  const projects = new ProjectsService(db as unknown as Db, {} as never, {} as never);
  const hit = vi.fn().mockResolvedValue(undefined);
  const controller = new FigmaImportController(projects, { hit });
  const upstream = vi.spyOn(globalThis, "fetch");
  return {
    write,
    hit,
    upstream,
    run: () => controller.importVariables("project", ImportBody.parse(body), "editor-id"),
  };
}

function captureHttp() {
  const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  const req = {
    headers: {},
    method: "POST",
    url: "/projects/project/figma/variables",
    originalUrl: "/projects/project/figma/variables",
    body,
  } as Request;
  const res = Object.assign(new EventEmitter(), {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  });
  new RequestContextMiddleware().use(req, res as unknown as ExpressResponse, vi.fn());
  const host = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as ArgumentsHost;
  return {
    finish: () => res.emit("finish"),
    serialize: (cause: unknown) => new DomainExceptionFilter().catch(cause, host),
    output: () => JSON.stringify([log.mock.calls, error.mock.calls, res.json.mock.calls]),
    res,
  };
}

afterEach(() => vi.restoreAllMocks());

describe("Figma variables import", () => {
  it("uses only the validated key, forwards the payload and makes no database writes", async () => {
    const { write, hit, upstream, run } = setup();
    const http = captureHttp();
    upstream.mockResolvedValue(Response.json(payload));
    expect(await run()).toEqual(payload);
    expect(upstream).toHaveBeenCalledWith(
      "https://api.figma.com/v1/files/Example123/variables/local",
      {
        headers: { "X-Figma-Token": secret },
        redirect: "error",
        signal: expect.any(AbortSignal) as unknown,
      },
    );
    expect(hit).toHaveBeenCalledWith({
      key: "figma-import:editor-id",
      limit: 10,
      windowSeconds: 60,
    });
    expect(write).not.toHaveBeenCalled();
    http.finish();
    expect(http.output()).toContain("request completed");
    expect(http.output()).not.toContain(secret);
  });

  it.each([
    [403, "figma_token_denied"],
    [404, "figma_file_missing"],
    [429, "figma_rate_limited"],
    [503, "figma_unavailable"],
    [200, "figma_unavailable"],
  ] as const)("maps status %i without exposing response excerpts", async (status, code) => {
    const { run, upstream, write } = setup();
    upstream.mockResolvedValue(new Response(secret, { status }));
    const http = captureHttp();
    await expect(
      run().catch((cause) => {
        http.serialize(cause);
        throw cause;
      }),
    ).rejects.toMatchObject({ code });
    http.finish();
    expect(http.output()).toContain(code);
    expect(http.output()).not.toContain(secret);
    expect(write).not.toHaveBeenCalled();
  });

  it("omits a malformed incoming body's excerpt from the serialized error", () => {
    const http = captureHttp();
    http.serialize(Object.assign(new SyntaxError(secret), { status: 400 }));
    expect(http.res.status).toHaveBeenCalledWith(400);
    expect(http.output()).not.toContain(secret);
  });

  it("bounds streamed bytes when content-length is missing", async () => {
    const { run, upstream } = setup();
    upstream.mockResolvedValue(new Response(new Uint8Array(5 * 1024 * 1024 + 1)));
    await expect(run()).rejects.toMatchObject({ code: "figma_too_large" });
  });

  it("discards transport errors that mention credentials", async () => {
    const { run, upstream } = setup();
    upstream.mockRejectedValue(new Error(secret));
    const result = await run().catch(toErrorResponse);
    expect(result).toMatchObject({ status: 502, body: { error: { code: "figma_unavailable" } } });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("requires edit rights and applies the user limit before contacting Figma", async () => {
    const viewer = setup("viewer");
    await expect(viewer.run()).rejects.toMatchObject({ code: "forbidden" });
    const editor = setup();
    editor.hit.mockRejectedValue(new Error("limited"));
    await expect(editor.run()).rejects.toThrow("limited");
    expect(editor.upstream).not.toHaveBeenCalled();
  });

  it("accepts a bare key and rejects other hosts, protocols and unsafe path segments", () => {
    expect(ImportBody.parse({ ...body, file: "Ab123" }).file).toBe("Ab123");
    for (const invalid of [
      "../Ab123",
      "http://figma.com/file/Ab123",
      "https://figma.com.example/design/Ab123",
      "https://figma.com/file/a%2Fb",
      "https://figma.com@other.example/design/Ab123",
    ]) {
      expect(ImportBody.safeParse({ ...body, file: invalid }).success).toBe(false);
    }
  });
});
