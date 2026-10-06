import { randomUUID } from "node:crypto";
import { Logger, type NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

const SAFE_ID = /^[\w.-]{1,64}$/;

/** Assigns a request id (honouring a sane incoming x-request-id), echoes it, and logs the completed request. */
export class RequestContextMiddleware implements NestMiddleware {
  private readonly logger = new Logger("Http");

  use(req: Request & { id?: string }, res: Response, next: NextFunction): void {
    const incoming = req.headers["x-request-id"];
    const id = typeof incoming === "string" && SAFE_ID.test(incoming) ? incoming : randomUUID();
    req.id = id;
    res.setHeader("x-request-id", id);
    const started = process.hrtime.bigint();
    res.on("finish", () => {
      this.logger.log({
        msg: "request completed",
        requestId: id,
        method: req.method,
        url: req.originalUrl,
        status: res.statusCode,
        durationMs: Number((process.hrtime.bigint() - started) / 1_000n) / 1000,
      });
    });
    next();
  }
}
