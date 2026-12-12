import { ConflictError, DomainError, DOMAIN_ERROR_CODES } from "@virta/schema/errors";
import { z } from "zod";
import type { AgentSession } from "../session/agent-session";

export type AgentApi = { apiUrl: string; request?: typeof fetch };

export function agentApi(
  { apiUrl, request = fetch }: AgentApi,
  route: "agent-uploads" | "agent-actions",
) {
  async function send(url: string, init: RequestInit, operation: string) {
    try {
      return await request(url, init);
    } catch {
      init.signal?.throwIfAborted();
      throw new ConflictError(`${operation} failed to connect`);
    }
  }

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
  };

  return { post, send };
}
