import { Inject, Injectable, type NestMiddleware } from "@nestjs/common";
import { ForbiddenError } from "@virta/schema/errors";
import { CONFIG, type Config } from "../config/config";
import type { NextFunction, Request, Response } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * CSRF defence for cookie-authenticated, state-changing requests, on top of SameSite=Lax:
 * a browser always sends Origin (or at least Referer) on cross-origin writes, so any write whose
 * origin is not the web app or the API itself is refused. Requests with neither header come from
 * non-browser clients, which cannot carry a victim's cookies.
 */
@Injectable()
export class OriginCheckMiddleware implements NestMiddleware {
  private readonly allowed: Set<string>;

  constructor(@Inject(CONFIG) config: Config) {
    this.allowed = new Set([new URL(config.WEB_URL).origin, new URL(config.API_URL).origin]);
  }

  use(req: Request, _res: Response, next: NextFunction): void {
    if (SAFE_METHODS.has(req.method)) return next();
    const { origin, referer } = req.headers;
    const source = origin ?? (referer === undefined ? undefined : originOf(referer));
    if (source === undefined || (source !== null && this.allowed.has(source))) return next();
    throw new ForbiddenError("Cross-origin request refused");
  }
}
