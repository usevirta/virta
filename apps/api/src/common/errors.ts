import {
  HttpException,
  HttpStatus,
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  DomainError,
  RateLimitedError,
  type DomainErrorCode,
  type ErrorBody,
} from "@virta/schema/errors";
import { redactUrl } from "./request-context";
import type { Request, Response } from "express";

const STATUS_BY_CODE: Record<DomainErrorCode, number> = {
  figma_token_denied: HttpStatus.FORBIDDEN,
  figma_file_missing: HttpStatus.NOT_FOUND,
  figma_rate_limited: HttpStatus.TOO_MANY_REQUESTS,
  figma_unavailable: HttpStatus.BAD_GATEWAY,
  figma_too_large: HttpStatus.PAYLOAD_TOO_LARGE,
  unauthenticated: HttpStatus.UNAUTHORIZED,
  forbidden: HttpStatus.FORBIDDEN,
  not_found: HttpStatus.NOT_FOUND,
  validation: HttpStatus.BAD_REQUEST,
  conflict: HttpStatus.CONFLICT,
  locked: HttpStatus.LOCKED,
  orphaned_refs: HttpStatus.CONFLICT,
  rate_limited: HttpStatus.TOO_MANY_REQUESTS,
};

const CODE_BY_STATUS: Partial<Record<number, DomainErrorCode>> = {
  [HttpStatus.UNAUTHORIZED]: "unauthenticated",
  [HttpStatus.FORBIDDEN]: "forbidden",
  [HttpStatus.NOT_FOUND]: "not_found",
  [HttpStatus.CONFLICT]: "conflict",
  [HttpStatus.LOCKED]: "locked",
  [HttpStatus.TOO_MANY_REQUESTS]: "rate_limited",
};

function statusOf(exception: unknown): number | undefined {
  if (exception instanceof HttpException) return exception.getStatus();
  const candidate = (exception as { status?: unknown } | null)?.status;
  return typeof candidate === "number" && candidate >= 400 && candidate < 500
    ? candidate
    : undefined;
}

export function toErrorResponse(exception: unknown): { status: number; body: ErrorBody } {
  if (exception instanceof DomainError) {
    return { status: STATUS_BY_CODE[exception.code], body: exception.toBody() };
  }
  // A dependency did not answer in time: the request can be retried as is. The thrower logs it.
  if (exception instanceof ServiceUnavailableException) {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      body: { error: { code: "internal", message: "Service temporarily unavailable, retry" } },
    };
  }
  const status = statusOf(exception);
  if (status !== undefined && status < 500) {
    const message = exception instanceof Error ? exception.message : "Bad request";
    return { status, body: { error: { code: CODE_BY_STATUS[status] ?? "validation", message } } };
  }
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    body: { error: { code: "internal", message: "Internal server error" } },
  };
}

@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger("ExceptionFilter");

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { id?: string }>();
    const response = http.getResponse<Response>();
    const { status, body } = toErrorResponse(exception);
    // Malformed JSON can be rejected before the controller, with a body excerpt in the message.
    const figmaImport = /\/figma\/variables\/?$/i.test(request.url.split("?")[0] ?? "");
    if (figmaImport && !(exception instanceof DomainError)) {
      body.error.message = status >= 500 ? "Internal server error" : "Invalid request";
    }
    const unavailable = exception instanceof ServiceUnavailableException;

    if (status >= 500 && !unavailable) {
      const err = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error({
        msg: "unhandled error",
        requestId: request.id,
        method: request.method,
        url: redactUrl(request.url),
        err: figmaImport
          ? { message: body.error.message }
          : { name: err.name, message: err.message, stack: err.stack },
      });
    }
    if (exception instanceof RateLimitedError) {
      response.setHeader("retry-after", String(exception.retryAfterSeconds));
    }
    if (unavailable) response.setHeader("retry-after", "1");
    response.status(status).json(body);
  }
}
