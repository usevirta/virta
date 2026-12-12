import { ForbiddenError, NotFoundError, UnauthenticatedError } from "@virta/schema/errors";
import { toolError, validationError } from "../errors";
import { callKindOf, type CallRateLimiter } from "../session/rate-limit";
import type { AgentSession, AgentSessions } from "../session/agent-session";
import type {
  CallToolResult,
  McpServer,
  ServerContext,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import type { McpScope } from "@virta/schema";
import type { z } from "zod";

/** Who calls the tools: the user behind the credential and the scopes the credential grants. */
export type McpActor = {
  userId: string;
  workspaceId: string;
  /** Effective scopes: what the credential grants and the owner's current role still allows. */
  scopes: readonly McpScope[];
  /** Id of the API token or OAuth grant, for audit and agent sessions. */
  credentialId: string;
  credentialKind: "api_token" | "oauth";
  /** Shown in the agent's presence label: the OAuth client's name or the API token's name. */
  clientName: string;
  /** OAuth: the access token row presented; the agent session is bound to it. */
  tokenRowId?: string;
};

export type ToolContext = {
  actor: McpActor;
  /** Aborted when the client cancels the call. */
  signal: AbortSignal;
  /**
   * The caller's agent session in a project, started on first use: reads and writes of project
   * documents and locks go through it, so the agent is a multiplayer actor.
   */
  session: (projectId: string) => Promise<AgentSession>;
};

export type ToolRegistryOptions = {
  /** Agent sessions; without them, tools that work in a project fail. */
  sessions?: AgentSessions;
  /** Per credential and per session call budgets; without it, calls are not limited. */
  limiter?: CallRateLimiter;
};

export type ToolDefinition<S extends z.ZodObject = z.ZodObject> = {
  /** Dotted name from 12 · Tools, such as `page.get`. */
  name: string;
  title: string;
  description: string;
  /** Arguments schema: advertised in `tools/list` and enforced before the handler runs. */
  input: S;
  /** Scope the credential must grant. The user's role on the target is checked by the handler. */
  permission: McpScope;
  annotations?: ToolAnnotations;
  /** Throw a `DomainError` to fail with a structured payload; any other throw is `internal`. */
  handler: (input: z.output<S>, ctx: ToolContext) => Promise<CallToolResult>;
};

/** Keeps the inferred input type of a tool definition. */
export function defineTool<S extends z.ZodObject>(
  definition: ToolDefinition<S>,
): ToolDefinition<S> {
  return definition;
}

/**
 * The tools the server exposes. A call goes through the same steps for every tool: caller
 * authenticated, credential scope, arguments validated with the tool's zod schema (issues keep
 * their paths), then the handler. Every failure is a tool result with a structured payload.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  constructor(private readonly options: ToolRegistryOptions = {}) {}

  register<S extends z.ZodObject>(definition: ToolDefinition<S>): this {
    if (this.tools.has(definition.name)) {
      throw new Error(`Tool ${definition.name} is already registered`);
    }
    this.tools.set(definition.name, definition);
    return this;
  }

  /**
   * The first scope a JSON-RPC message (or batch) needs and `scopes` lacks: the permission of a
   * `tools/call` of a registered tool. Null when every call is allowed.
   */
  missingScope(message: unknown, scopes: readonly McpScope[]): McpScope | null {
    for (const entry of Array.isArray(message) ? message : [message]) {
      const { method, params } = (entry ?? {}) as { method?: unknown; params?: { name?: unknown } };
      if (method !== "tools/call" || typeof params?.name !== "string") continue;
      const definition = this.tools.get(params.name);
      if (definition && !scopes.includes(definition.permission)) return definition.permission;
    }
    return null;
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  /** Runs the checks that precede the handler; returns the parsed arguments or the failure. */
  private admit(
    definition: ToolDefinition,
    args: unknown,
    actor: McpActor | null,
  ): { ok: true; actor: McpActor; input: unknown } | { ok: false; result: CallToolResult } {
    if (!actor) return { ok: false, result: toolError(new UnauthenticatedError()) };
    if (!actor.scopes.includes(definition.permission)) {
      return {
        ok: false,
        result: toolError(
          new ForbiddenError(`The credential lacks the ${definition.permission} scope`),
        ),
      };
    }
    const parsed = definition.input.safeParse(args ?? {});
    if (!parsed.success) return { ok: false, result: toolError(validationError(parsed.error)) };
    return { ok: true, actor, input: parsed.data };
  }

  /** Calls a tool directly, as `tools/call` does. */
  async call(
    name: string,
    args: unknown,
    actor: McpActor | null,
    signal: AbortSignal = new AbortController().signal,
    mcpSessionId: string | null = null,
  ): Promise<CallToolResult> {
    const definition = this.tools.get(name);
    if (!definition) return toolError(new NotFoundError(`Unknown tool ${name}`));
    const admitted = this.admit(definition, args, actor);
    if (!admitted.ok) return admitted.result;
    return this.run(definition, admitted.input, admitted.actor, signal, mcpSessionId);
  }

  /**
   * Registers every tool on a server (per request, or per client session for legacy clients).
   * The caller is resolved for every call from its request, so a session never outlives the
   * scopes of the token presenting it. The `tools/call` middleware runs the checks first, so the
   * SDK's own validation (which reports issues as plain text) never fails a call.
   */
  install(server: McpServer, actorOf: (ctx: ServerContext) => McpActor | null): void {
    for (const definition of this.tools.values()) {
      server.registerTool(
        definition.name,
        {
          title: definition.title,
          description: definition.description,
          inputSchema: definition.input,
          ...(definition.annotations ? { annotations: definition.annotations } : {}),
        },
        (input: unknown, ctx: ServerContext) =>
          // Only reached after `admit`, so the actor is present.
          this.run(
            definition,
            input,
            actorOf(ctx) as McpActor,
            ctx.mcpReq.signal,
            ctx.sessionId ?? null,
          ),
      );
    }
    server.server.use("tools/call", async (request, ctx, next) => {
      const params = (request.params ?? {}) as { name?: unknown; arguments?: unknown };
      const definition = typeof params.name === "string" ? this.tools.get(params.name) : undefined;
      if (definition) {
        const admitted = this.admit(definition, params.arguments, actorOf(ctx));
        if (!admitted.ok) return admitted.result;
      }
      return next(request, ctx);
    });
  }

  /**
   * Counts the call against the credential's budget (and the session's, once the handler opens
   * one), runs the handler, and audit-logs calls that change something.
   */
  private async run(
    definition: ToolDefinition,
    input: unknown,
    actor: McpActor,
    signal: AbortSignal,
    mcpSessionId: string | null,
  ): Promise<CallToolResult> {
    const { sessions, limiter } = this.options;
    const kind = callKindOf(definition.permission);
    const call: { session: AgentSession | null } = { session: null };
    let result: CallToolResult;
    try {
      await limiter?.credential(actor.credentialId, kind);
      const session = async (projectId: string) => {
        if (!sessions) throw new Error("Agent sessions are not configured");
        const opened = await sessions.forProject(actor, projectId, mcpSessionId);
        if (call.session !== opened) await limiter?.session(opened.id, actor.credentialId, kind);
        call.session = opened;
        return opened;
      };
      // `input` is the output of `definition.input`, checked by `admit` or by the SDK.
      result = await definition.handler(input as z.output<z.ZodObject>, { actor, signal, session });
    } catch (error) {
      result = toolError(error);
    }
    if (call.session && kind === "write") {
      await call.session.audit("agent.action", definition.name, { ok: result.isError !== true });
    }
    return result;
  }
}
