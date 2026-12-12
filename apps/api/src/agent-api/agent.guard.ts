import {
  createParamDecorator,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import {
  MCP_CREDENTIAL_LIMITS,
  requiresOptIn,
  effectiveScopes,
  resolveProjectRole,
  type McpScope,
} from "@virta/schema";
import { createCredentialVerifier } from "@virta/schema/api-tokens";
import { ForbiddenError, UnauthenticatedError } from "@virta/schema/errors";
import { findMcpCredential, mcpResourceUrl, type McpCredential } from "@virta/schema/oauth";
import { z } from "zod";
import { agentActor } from "../auth/agent-actor";
import { RateLimiter } from "../auth/rate-limiter";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import type { LiveAgentSession } from "@virta/schema/agent-sessions";
import type { Db } from "@virta/schema/db";
import type { Request } from "express";
import type { Redis } from "ioredis";

export const AgentScope = Reflector.createDecorator<McpScope | [McpScope, ...McpScope[]]>();
export const SensitiveAgentAction = Reflector.createDecorator<boolean>();
type AgentRequest = Request & { agent?: McpCredential };
export const CurrentAgent = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const { agent } = ctx.switchToHttp().getRequest<AgentRequest>();
  if (!agent) throw new UnauthenticatedError();
  return agent;
});

@Injectable()
export class AgentGuard implements CanActivate {
  private readonly verifier;
  constructor(
    @Inject(DB) db: Db,
    @Inject(REDIS) redis: Redis,
    @Inject(CONFIG) config: Config,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {
    const resource = mcpResourceUrl(config.MCP_URL);
    this.verifier = createCredentialVerifier({
      db,
      redis,
      lookup: (database, secret, now) => findMcpCredential(database, secret, resource, now),
    });
  }

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<AgentRequest>();
    const secret = /^Bearer +([!-~]+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!secret) throw new UnauthenticatedError();
    const credential = await this.verifier.verify(secret, req.ip ?? "unknown");
    if (!credential) throw new UnauthenticatedError();
    const required = this.reflector.get(AgentScope, ctx.getHandler());
    const role = resolveProjectRole(credential.role, null, null);
    if (!role || !required) throw new ForbiddenError();
    const scopes = effectiveScopes(credential.scopes, role);
    const grants = typeof required === "string" ? [required] : required;
    if (!grants.every((grant) => scopes.includes(grant))) throw new ForbiddenError();
    // Direct API requests and forwarded calls share this budget independently of the MCP transport.
    const kind =
      grants.some(requiresOptIn) || this.reflector.get(SensitiveAgentAction, ctx.getHandler())
        ? "sensitive"
        : grants.every((scope) => scope === "read")
          ? "read"
          : "write";
    await this.limiter.hit({
      key: `agent-api:${kind}:${credential.credentialId}`,
      ...MCP_CREDENTIAL_LIMITS[kind],
    });
    req.agent = { ...credential, scopes };
    return true;
  }
}

// Project actions authenticate with the session proof and the current project role.
type ProjectRequest = Request & { agentSession?: LiveAgentSession };
export const CurrentAgentSession = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const { agentSession } = ctx.switchToHttp().getRequest<ProjectRequest>();
  if (!agentSession) throw new UnauthenticatedError();
  return agentSession;
});

@Injectable()
export class AgentSessionGuard implements CanActivate {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<ProjectRequest>();
    const required = this.reflector.get(AgentScope, ctx.getHandler());
    const id = z.uuid().safeParse(req.params.sessionId);
    if (!required || !id.success) throw new ForbiddenError();
    const [first, ...rest] = typeof required === "string" ? ([required] as const) : required;
    const live = await agentActor(this.db, id.data, req.headers.authorization, first);
    const scopes = effectiveScopes(live.scopes, live.projectRole);
    if (!rest.every((scope) => scopes.includes(scope))) throw new ForbiddenError();
    req.agentSession = live;
    return true;
  }
}
