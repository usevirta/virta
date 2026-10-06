import { DOMAIN_ERROR_CODES, type ErrorCode } from "@virta/schema/errors";
import { z } from "zod";

/** Codes the UI can show: the shared API codes plus the failures that never reach the server. */
export type ApiErrorCode = ErrorCode | "network";

const API_ERROR_CODES: readonly string[] = [...DOMAIN_ERROR_CODES, "internal"];

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && API_ERROR_CODES.includes(value);
}

const ErrorEnvelope = z.object({
  error: z.object({
    code: z.string(),
    message: z.string().optional(),
    details: z.unknown().optional(),
  }),
});

/** A failed API call. `code` is stable and translated by the UI; `message` is for developers. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    readonly status: number,
    message: string,
    readonly details?: unknown,
    /** Seconds to wait before retrying, from `Retry-After` (429 responses). */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

/** `Retry-After` carries either a number of seconds or an HTTP date. */
export function parseRetryAfter(
  value: string | null,
  now: number = Date.now(),
): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

async function toApiError(response: Response): Promise<ApiError> {
  const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const parsed = ErrorEnvelope.safeParse(body);
  if (!parsed.success) {
    return new ApiError("internal", response.status, `Unexpected response (${response.status})`);
  }
  const { code, message, details } = parsed.data.error;
  return new ApiError(
    isErrorCode(code) ? code : "internal",
    response.status,
    message ?? code,
    details,
    retryAfter,
  );
}

export type ApiMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export type ApiClient = {
  /** Absolute or root-relative URL of an API route, for navigations such as the OAuth start. */
  url(path: string): string;
  /** Request whose successful body is JSON, validated against `schema`. */
  json<T>(method: ApiMethod, path: string, schema: z.ZodType<T>, body?: unknown): Promise<T>;
  /** Request whose successful response has no body (202, 204). */
  send(method: ApiMethod, path: string, body?: unknown): Promise<void>;
};

export type ApiClientOptions = {
  baseUrl: string;
  fetch?: typeof fetch;
};

export function createApiClient({ baseUrl, fetch: fetchImpl }: ApiClientOptions): ApiClient {
  const base = baseUrl.replace(/\/+$/, "");
  const url = (path: string) => `${base}${path.startsWith("/") ? path : `/${path}`}`;

  async function request(method: ApiMethod, path: string, body: unknown): Promise<Response> {
    const doFetch = fetchImpl ?? globalThis.fetch.bind(globalThis);
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await doFetch(url(path), {
        method,
        headers,
        credentials: "include",
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (cause) {
      throw new ApiError("network", 0, cause instanceof Error ? cause.message : "Network error");
    }
    if (!response.ok) throw await toApiError(response);
    return response;
  }

  return {
    url,
    async json(method, path, schema, body) {
      const response = await request(method, path, body);
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ApiError("internal", response.status, "Response body is not valid JSON");
      }
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        throw new ApiError(
          "internal",
          response.status,
          "Response does not match the expected shape",
        );
      }
      return parsed.data;
    },
    async send(method, path, body) {
      await request(method, path, body);
    },
  };
}

/** `VITE_API_URL` when set, the local API in development, the proxy mount `/api` otherwise. */
export function resolveApiBaseUrl(env: { VITE_API_URL?: string; DEV: boolean }): string {
  const configured = env.VITE_API_URL?.trim();
  if (configured) return configured;
  return env.DEV ? "http://localhost:3101" : "/api";
}

export const apiClient = createApiClient({ baseUrl: resolveApiBaseUrl(import.meta.env) });
