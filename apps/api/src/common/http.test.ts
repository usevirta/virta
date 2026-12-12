import "reflect-metadata";
import { once } from "node:events";
import { IncomingMessage, ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import { Body, Controller, Post } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { expect, it } from "vitest";
import { configureHttp } from "./http";
import type { Config } from "../config/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Socket } from "node:net";

@Controller("agent-actions/:sessionId")
class Receiver {
  @Post(["snapshot.replay", "render"])
  receive(@Body() body: { actions: unknown[] }) {
    return body.actions.length;
  }
}

it("allows a full replay envelope only on the bounded snapshot route", async () => {
  const module = await Test.createTestingModule({ controllers: [Receiver] }).compile();
  const app = module.createNestApplication<NestExpressApplication>({ logger: false });
  configureHttp(app, { TRUST_PROXY: false, WEB_URL: "https://web.test" } as Config);
  await app.init();
  const server = app.getHttpServer();
  async function post(route: string, count: number) {
    const body = Buffer.from(
      JSON.stringify({
        kind: "snapshot.replay",
        pageId: "page00000001",
        snapshotId: "snap00000001",
        actions: Array.from({ length: count }, () => ({
          t: "type",
          text: "x".repeat(9900),
          replace: true,
          target: { vid: "aaaaaaaa" },
        })),
      }),
    );
    const socket = new PassThrough() as unknown as Socket;
    socket.resume();
    const req = new IncomingMessage(socket);
    req.method = "POST";
    req.url = "/agent-actions/123/" + route;
    req.headers = { "content-type": "application/json", "content-length": String(body.length) };
    const res = new ServerResponse(req);
    res.assignSocket(socket);
    const finished = once(res, "finish");
    server.emit("request", req, res);
    req.push(body);
    req.complete = true;
    req.push(null);
    await finished;
    return res.statusCode;
  }
  try {
    expect(await post("snapshot.replay", 52)).toBe(201);
    expect(await post("render", 26)).toBe(413);
    expect(await post("snapshot.replay", 110)).toBe(413);
  } finally {
    await app.close();
  }
});
