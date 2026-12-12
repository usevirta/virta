import { agentOutputs, type agentInputs } from "@virta/schema";
import {
  UnauthenticatedError,
  ConflictError,
  DomainError,
  DOMAIN_ERROR_CODES,
} from "@virta/schema/errors";
import { z } from "zod";
import { requestBearer } from "../auth";
import type { AgentSession } from "../session/agent-session";
import type { ToolContext } from "../tools/registry";

export type AgentApi = { apiUrl: string; request?: typeof fetch };

function apiSender(request: typeof fetch) {
  async function send(url: string, init: RequestInit, operation: string) {
    try {
      return await request(url, init);
    } catch {
      init.signal?.throwIfAborted();
      throw new ConflictError(`${operation} failed to connect`);
    }
  }

  return send;
}
async function parseResponse<T extends z.ZodType>(
  response: Response,
  operation: string,
  schema: T,
): Promise<z.output<T>> {
  if (!response.ok) {
    const parsed = z
      .object({
        error: z.object({
          code: z.enum(DOMAIN_ERROR_CODES),
          message: z.string(),
          details: z.unknown().optional(),
        }),
      })
      .safeParse(await response.json().catch(() => null));
    if (parsed.success) {
      const { error } = parsed.data;
      throw new DomainError(error.code, error.message, error.details);
    }
    throw new ConflictError(`${operation} failed (HTTP ${String(response.status)})`);
  }
  const result = schema.safeParse(await response.json().catch(() => null));
  if (!result.success) throw new ConflictError(`${operation} returned an invalid response`);
  return result.data;
}

export function workspaceApi<K extends keyof typeof agentInputs>(
  deps: AgentApi,
  ctx: ToolContext,
  path: K,
  body: z.input<(typeof agentInputs)[K]>,
): Promise<z.output<(typeof agentOutputs)[K]>>;
export async function workspaceApi(
  { apiUrl, request = fetch }: AgentApi,
  { actor, signal }: ToolContext,
  path: keyof typeof agentInputs,
  body: unknown,
) {
  const token = requestBearer(actor);
  if (!token) throw new UnauthenticatedError();
  const operation = `Agent API ${path}`;
  const response = await apiSender(request)(
    `${apiUrl.replace(/\/+$/, "")}/agent-api/${path}`,
    {
      method: "POST",
      redirect: "error",
      signal,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    operation,
  );
  return parseResponse(response, operation, agentOutputs[path]);
}

export function agentApi(
  { apiUrl, request = fetch }: AgentApi,
  route: "agent-uploads" | "agent-actions",
) {
  const send = apiSender(request);
  const post = async <T extends z.ZodType>(
    agent: AgentSession,
    signal: AbortSignal,
    path: string,
    body: Record<string, unknown>,
    schema: T,
  ) => {
    const operation = `${route === "agent-uploads" ? "Asset" : "Agent"} API ${path}`;
    const response = await send(
      `${apiUrl.replace(/\/+$/, "")}/${route}/${agent.id}/${path}`,
      {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          authorization: `Bearer ${agent.sessionSecret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
      operation,
    );
    return parseResponse(response, operation, schema);
  };

  return { post, send };
}
