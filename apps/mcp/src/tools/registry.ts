import { ResourceTemplate } from "@modelcontextprotocol/server";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthenticatedError,
} from "@virta/schema/errors";
import {
  AGENT_SESSIONS_DISABLED,
  protocolError,
  resourceError,
  toolError,
  validationError,
} from "../errors";
import { callKindOf, type CallRateLimiter } from "../session/rate-limit";
import type { AgentSession, AgentSessions, SessionTarget } from "../session/agent-session";
import type {
  CallToolResult,
  McpServer,
  ReadResourceResult,
  Resource,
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
  session: (projectId: string | SessionTarget) => Promise<AgentSession>;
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
  permission: McpScope | readonly [McpScope, ...McpScope[]];
  draftTarget?: boolean | "explicit";
  annotations?: ToolAnnotations;
  /** Throw a `DomainError` to fail with a structured payload; any other throw is `internal`. */
  handler: (input: z.output<S>, ctx: ToolContext) => Promise<CallToolResult>;
};

/** What a resource read returns: one or more text contents. */
export type ResourceContents = ReadResourceResult["contents"];

/** A concrete resource a template lists (`resources/list`). */
export type ListedResource = Pick<Resource, "uri" | "name" | "title" | "description">;

export type ResourceDefinition<V extends z.ZodObject = z.ZodObject> = {
  name: string;
  /** A fixed URI, or a URI template (RFC 6570) whose variables `variables` checks. */
  uri: string;
  title: string;
  description: string;
  mimeType: string;
  /**
   * The template's variables: a value it rejects is a resource that does not exist. Every
   * resource needs the `read` scope; the user's access to the target is checked by `read`.
   */
  variables: V;
  /** The concrete resources of a template the caller can read; none are listed without it. */
  list?: (ctx: ToolContext) => Promise<ListedResource[]>;
  read: (uri: URL, variables: z.output<V>, ctx: ToolContext) => Promise<ResourceContents>;
};

/** Keeps the inferred variables type of a resource definition. */
export function defineResource<V extends z.ZodObject>(
  definition: ResourceDefinition<V>,
): ResourceDefinition<V> {
  return definition;
}

/** Keeps the inferred input type of a tool definition. */
export function defineTool<S extends z.ZodObject>(
  definition: ToolDefinition<S>,
): ToolDefinition<S> {
  return definition;
}

/**
 * The name a tool is advertised under: dots become underscores, since some clients (ChatGPT)
 * only accept letters, digits, underscores and hyphens. Calls by the dotted name still resolve.
 */
export function wireToolName(name: string): string {
  return name.replaceAll(".", "_");
}

const STANDARD_FORMATS = new Set([
  "date-time",
  "date",
  "time",
  "duration",
  "email",
  "hostname",
  "ipv4",
  "ipv6",
  "uri",
  "uri-reference",
  "uuid",
]);
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions"]);
const SCALAR_TYPES = ["string", "number", "boolean", "null"];
/** Any JSON value, typed at every level (arrays need `items`, which ChatGPT checks). */
const ANY_JSON_VALUE = {
  anyOf: [
    { type: SCALAR_TYPES },
    { type: "object", additionalProperties: true },
    { type: "array", items: { type: SCALAR_TYPES } },
  ],
};

/**
 * The advertised copy of an input schema, in the subset every client accepts (ChatGPT rejects
 * some 2020-12 keywords): no dialect, no regex next to `format: "uuid"`, `anyOf` for `oneOf`,
 * tuples as bounded arrays, no `propertyNames`, `contentEncoding`, Unicode property regexes or
 * non-standard formats. Arguments are still
 * validated with the full zod schema.
 */
export function compactSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactSchema);
  if (value === null || typeof value !== "object") return value;
  const schema = value as Record<string, unknown>;
  // An empty schema (any value) carries no type, which ChatGPT rejects: spell out every type.
  if (Object.keys(schema).length === 0) return ANY_JSON_VALUE;
  const uuid = schema["format"] === "uuid";
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(schema)) {
    if (key === "$schema" || key === "propertyNames" || key === "contentEncoding") continue;
    if (uuid && key === "pattern") continue;
    // ChatGPT compiles patterns with a regex engine without Unicode property escapes, and
    // rejects formats outside the standard set: such constraints stay server side only.
    if (key === "pattern" && typeof item === "string" && /\\[pP]\{/.test(item)) continue;
    if (key === "format" && typeof item === "string" && !STANDARD_FORMATS.has(item)) continue;
    if (key === "oneOf") {
      result["anyOf"] = compactSchema(item);
      continue;
    }
    if (key === "prefixItems" && Array.isArray(item)) {
      result["items"] = { anyOf: compactSchema(item) };
      result["minItems"] ??= item.length;
      result["maxItems"] ??= item.length;
      continue;
    }
    if (SCHEMA_MAPS.has(key) && item !== null && typeof item === "object") {
      // A map of names to schemas, not a schema: an empty map stays empty.
      result[key] = Object.fromEntries(
        Object.entries(item).map(([name, schema]) => [name, compactSchema(schema)]),
      );
      continue;
    }
    result[key] = compactSchema(item);
  }
  return result;
}

function requiredScopes(
  { permission, draftTarget }: ToolDefinition,
  args: unknown,
): readonly McpScope[] {
  if (
    draftTarget &&
    typeof args === "object" &&
    args &&
    "libraryId" in args &&
    args.libraryId !== undefined &&
    (draftTarget === true || ("draft" in args && args.draft === true))
  )
    return typeof permission !== "string" && permission.includes("lock")
      ? ["library", "lock"]
      : ["library"];

  return typeof permission === "string" ? [permission] : permission;
}

/**
 * The tools the server exposes. A call goes through the same steps for every tool: caller
 * authenticated, credential scope, arguments validated with the tool's zod schema (issues keep
 * their paths), then the handler. Every failure is a tool result with a structured payload.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly resources = new Map<string, ResourceDefinition>();

  constructor(private readonly options: ToolRegistryOptions = {}) {}

  register<S extends z.ZodObject>(definition: ToolDefinition<S>): this {
    const key = wireToolName(definition.name);
    if (this.tools.has(key)) {
      throw new Error(`Tool ${definition.name} is already registered`);
    }
    this.tools.set(key, definition);
    return this;
  }

  registerResource<V extends z.ZodObject>(definition: ResourceDefinition<V>): this {
    if ([...this.resources.values()].some((known) => known.uri === definition.uri)) {
      throw new Error(`Resource ${definition.uri} is already registered`);
    }
    if (this.resources.has(definition.name)) {
      throw new Error(`Resource ${definition.name} is already registered`);
    }
    this.resources.set(definition.name, definition);
    return this;
  }

  /**
   * The first scope a JSON-RPC message (or batch) needs and `scopes` lacks: the permission of a
   * `tools/call` of a registered tool, `read` to list or read resources. Null when every call is
   * allowed.
   */
  missingScope(message: unknown, scopes: readonly McpScope[]): McpScope | null {
    for (const entry of Array.isArray(message) ? message : [message]) {
      const { method, params } = (entry ?? {}) as {
        method?: unknown;
        params?: { name?: unknown; arguments?: unknown };
      };
      if (
        this.resources.size > 0 &&
        (method === "resources/read" || method === "resources/list") &&
        !scopes.includes("read")
      ) {
        return "read";
      }
      if (method !== "tools/call" || typeof params?.name !== "string") continue;
      const definition = this.tools.get(wireToolName(params.name));
      if (definition) {
        const missing = requiredScopes(definition, params.arguments).find(
          (scope) => !scopes.includes(scope),
        );
        if (missing) return missing;
      }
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
    const missing = requiredScopes(definition, args).find((scope) => !actor.scopes.includes(scope));
    if (missing) {
      return {
        ok: false,
        result: toolError(new ForbiddenError(`The credential lacks the ${missing} scope`)),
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
    const definition = this.tools.get(wireToolName(name));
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
        wireToolName(definition.name),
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
    for (const definition of this.resources.values()) {
      const metadata = {
        title: definition.title,
        description: definition.description,
        mimeType: definition.mimeType,
      };
      const read = (uri: URL, variables: unknown, ctx: ServerContext) =>
        this.readResource(definition, uri, variables, actorOf(ctx), ctx);
      if (!definition.uri.includes("{")) {
        server.registerResource(definition.name, definition.uri, metadata, (uri, ctx) =>
          read(uri, {}, ctx),
        );
        continue;
      }
      const { list } = definition;
      const template = new ResourceTemplate(definition.uri, {
        list: list
          ? async (ctx) => ({
              // Authorized and counted once per request, by the `resources/list` middleware.
              resources: await this.withContext(
                actorOf(ctx),
                ctx,
                definition.uri,
                (context) => list(context),
                false,
              ),
            })
          : undefined,
      });
      server.registerResource(definition.name, template, metadata, (uri, variables, ctx) =>
        read(uri, variables, ctx),
      );
    }
    if (this.resources.size > 0) {
      // One `resources/list` request is one read call, however many templates it enumerates.
      server.server.use("resources/list", async (request, ctx, next) => {
        const actor = actorOf(ctx);
        try {
          this.authorizeRead(actor);
          await this.options.limiter?.credential(actor.credentialId, "read");
        } catch (error) {
          throw protocolError(error);
        }
        return next(request, ctx);
      });
    }
    // Each credential sees only the tools its scopes can call: smaller lists for limited tokens,
    // which some clients (ChatGPT) need, and no tool advertised that would only be refused.
    server.server.use("tools/list", async (request, ctx, next) => {
      const result = (await next(request, ctx)) as {
        tools?: { name: string; inputSchema?: unknown }[];
      };
      const actor = actorOf(ctx);
      if (!actor || !Array.isArray(result.tools)) return result;
      return {
        ...result,
        tools: result.tools
          .filter((tool) => {
            const definition = this.tools.get(tool.name);
            return (
              !definition ||
              requiredScopes(definition, {}).every((scope) => actor.scopes.includes(scope))
            );
          })
          .map((tool) => {
            const definition = this.tools.get(tool.name);
            // Each tool needs the OAuth credential (ChatGPT reads `securitySchemes`, under
            // `_meta` and at the top level, to know the app requires account linking).
            const securitySchemes = [
              {
                type: "oauth2",
                scopes: definition ? [...requiredScopes(definition, {})] : [],
              },
            ];
            const meta = (tool as { _meta?: Record<string, unknown> })._meta;
            return {
              ...tool,
              inputSchema: compactSchema(tool.inputSchema),
              securitySchemes,
              _meta: { ...meta, securitySchemes },
            };
          }),
      };
    });
    server.server.use("tools/call", async (request, ctx, next) => {
      const params = (request.params ?? {}) as { name?: unknown; arguments?: unknown };
      const name = typeof params.name === "string" ? wireToolName(params.name) : undefined;
      const definition = name === undefined ? undefined : this.tools.get(name);
      if (definition) {
        const admitted = this.admit(definition, params.arguments, actorOf(ctx));
        if (!admitted.ok) return admitted.result;
      }
      // A call by the dotted name reaches the tool registered under its wire name.
      return next(
        name === undefined ? request : { ...request, params: { ...request.params, name } },
        ctx,
      );
    });
  }

  /**
   * Reads a resource: caller authenticated with the `read` scope, variables valid (otherwise the
   * resource does not exist), then the definition's reader, counted as a read call. Failures are
   * JSON-RPC errors (see `resourceError`).
   */
  private async readResource(
    definition: ResourceDefinition,
    uri: URL,
    variables: unknown,
    actor: McpActor | null,
    ctx: ServerContext,
  ): Promise<ReadResourceResult> {
    const parsed = definition.variables.safeParse(variables);
    if (!parsed.success) throw resourceError(new NotFoundError("Resource not found"), uri.href);
    const contents = await this.withContext(actor, ctx, uri.href, (context) =>
      definition.read(uri, parsed.data, context),
    );
    return { contents };
  }

  /** Fails unless the caller is authenticated with the `read` scope. */
  private authorizeRead(actor: McpActor | null): asserts actor is McpActor {
    if (!actor) throw new UnauthenticatedError();
    if (!actor.scopes.includes("read")) {
      throw new ForbiddenError("The credential lacks the read scope");
    }
  }

  /**
   * Runs a resource callback for an authenticated caller with `read`, as a read call counted
   * against the credential unless `charge` is false (already counted for the request).
   */
  private async withContext<T>(
    actor: McpActor | null,
    ctx: ServerContext,
    uri: string,
    callback: (context: ToolContext) => Promise<T>,
    charge = true,
  ): Promise<T> {
    try {
      this.authorizeRead(actor);
      const { limiter } = this.options;
      if (charge) await limiter?.credential(actor.credentialId, "read");
      const opened = new Set<string>();
      return await callback({
        actor,
        signal: ctx.mcpReq.signal,
        session: async (projectId) => {
          const session = await this.openSession(actor, projectId, ctx.sessionId ?? null);
          if (!opened.has(session.id)) {
            opened.add(session.id);
            await limiter?.session(session.id, actor.credentialId, "read");
          }
          return session;
        },
      });
    } catch (error) {
      throw resourceError(error, uri);
    }
  }

  private openSession(
    actor: McpActor,
    projectId: string | SessionTarget,
    mcpSessionId: string | null,
    required: readonly McpScope[] = ["read"],
  ): Promise<AgentSession> {
    const { sessions } = this.options;
    if (!sessions) throw new ConflictError(AGENT_SESSIONS_DISABLED);
    if (typeof projectId !== "string")
      return sessions.forTarget(actor, projectId, mcpSessionId, required);
    return sessions.forProject(actor, projectId, mcpSessionId, required);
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
    const { limiter } = this.options;
    const required = requiredScopes(definition, input);
    const kind = callKindOf(required);
    const call: { session: AgentSession | null } = { session: null };
    let result: CallToolResult;
    try {
      await limiter?.credential(actor.credentialId, kind);
      const session = async (projectId: string | SessionTarget) => {
        const contextOnly =
          definition.draftTarget && required.includes("library") && typeof projectId === "string";
        const opened = await this.openSession(
          actor,
          projectId,
          mcpSessionId,
          contextOnly ? ["read"] : required,
        );
        if (call.session !== opened) await limiter?.session(opened.id, actor.credentialId, kind);
        if (!contextOnly) call.session = opened;
        return opened;
      };
      // `input` is the output of `definition.input`, checked by `admit` or by the SDK.
      result = await definition.handler(input as z.output<z.ZodObject>, { actor, signal, session });
    } catch (error) {
      result = toolError(error, definition.name);
    }
    if (call.session && kind !== "read" && !definition.annotations?.readOnlyHint) {
      await call.session.audit("agent.action", definition.name, { ok: result.isError !== true });
    }
    return result;
  }
}
