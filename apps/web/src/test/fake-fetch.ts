import { createApiClient, type ApiClient } from "../app/api-client";

export type FakeCall = {
  method: string;
  url: string;
  /** Query string, only present when the URL has one. */
  search?: string;
  body: unknown;
  credentials?: string;
};
export type FakeResponse = Response | ((call: FakeCall) => Response | Promise<Response>);

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

export function errorResponse(
  status: number,
  code: string,
  headers: Record<string, string> = {},
): Response {
  return jsonResponse({ error: { code, message: code } }, { status, headers });
}

/** A fetch stand-in routed by `"METHOD /path"`; every call is recorded in `calls`. */
export function fakeApi(routes: Record<string, FakeResponse>): {
  client: ApiClient;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const call: FakeCall = {
      method: init?.method ?? "GET",
      url: url.pathname,
      ...(url.search ? { search: url.search } : {}),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      credentials: init?.credentials,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.url}`];
    if (!route) return errorResponse(404, "not_found");
    return typeof route === "function" ? route(call) : route.clone();
  };
  return { client: createApiClient({ baseUrl: "http://api.test", fetch: fakeFetch }), calls };
}
