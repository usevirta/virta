import { Inject, Injectable } from "@nestjs/common";
import { can, resolveProjectRole, effectiveScopes, type McpScope } from "@virta/schema";
import {
  createApiTokenVerifier,
  generateApiToken,
  type ApiTokenExpiryDays,
  type ApiTokenVerifier,
  type VerifiedApiToken,
} from "@virta/schema/api-tokens";
import { apiTokens, type Db } from "@virta/schema/db";
import { ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, desc, eq, isNull } from "drizzle-orm";
import { AccessEventsService } from "../access/access-events.service";
import { AuditService } from "../audit/audit.service";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import { lockWorkspaceAsMember, memberRole, type Tx } from "../workspaces/access";
import type { Redis } from "ioredis";

export type ApiTokenDto = {
  id: string;
  name: string;
  scopes: string[];
  /** Null for tokens from before prefixes existed (they never verify). */
  prefix: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
};

export type CreatedApiTokenDto = { token: ApiTokenDto; secret: string };

export type CreateApiTokenInput = {
  name: string;
  scopes: McpScope[];
  expiresInDays: ApiTokenExpiryDays | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

const dtoColumns = {
  id: apiTokens.id,
  name: apiTokens.name,
  scopes: apiTokens.scopes,
  prefix: apiTokens.prefix,
  createdAt: apiTokens.createdAt,
  lastUsedAt: apiTokens.lastUsedAt,
  expiresAt: apiTokens.expiresAt,
};

/**
 * Personal API tokens of the caller in one workspace. Creating one needs the "create API
 * tokens" permission (admin, editor); the secret is returned once and only its digest is kept.
 * Revoking marks the row, so the next verification fails; leaving the workspace revokes too.
 */
@Injectable()
export class ApiTokensService {
  private readonly verifier: ApiTokenVerifier;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) redis: Redis,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessEventsService) private readonly access: AccessEventsService,
  ) {
    this.verifier = createApiTokenVerifier({ db, redis });
  }

  async list(workspaceId: string, userId: string): Promise<ApiTokenDto[]> {
    await this.assertMember(workspaceId, userId);
    return this.db
      .select(dtoColumns)
      .from(apiTokens)
      .where(
        and(
          eq(apiTokens.workspaceId, workspaceId),
          eq(apiTokens.userId, userId),
          isNull(apiTokens.revokedAt),
        ),
      )
      .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
  }

  async create(
    workspaceId: string,
    userId: string,
    input: CreateApiTokenInput,
  ): Promise<CreatedApiTokenDto> {
    const { secret, prefix, hash } = generateApiToken();
    const expiresAt =
      input.expiresInDays === null ? null : new Date(Date.now() + input.expiresInDays * DAY_MS);
    return this.db.transaction(async (tx) => {
      // Member removal takes the same workspace lock, so it either happens before (and this
      // check fails) or after the insert (and its trigger revokes the new token).
      const { role } = await lockWorkspaceAsMember(tx, workspaceId, userId);
      const effective = resolveProjectRole(role, null, null);
      if (effective === null || !can(effective, "connectGitAndTokens")) {
        throw new ForbiddenError("Your role cannot create API tokens");
      }
      const token = await this.insertToken(tx, {
        userId,
        workspaceId,
        name: input.name,
        // `read` is implied by every token (an agent always opens the project first).
        scopes: effectiveScopes(input.scopes, role),
        hash,
        prefix,
        expiresAt,
      });
      if (!token) throw new Error("Token insert returned no row");
      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind: "user",
          action: "agent.token_create",
          target: token.id,
          meta: { name: token.name, scopes: token.scopes, prefix, expiresAt },
        },
        tx,
      );
      return { token, secret };
    });
  }

  /** The insert step of `create`, run under the workspace lock. */
  protected async insertToken(
    tx: Tx,
    values: typeof apiTokens.$inferInsert,
  ): Promise<ApiTokenDto | undefined> {
    const [token] = await tx.insert(apiTokens).values(values).returning(dtoColumns);
    return token;
  }

  async revoke(workspaceId: string, userId: string, tokenId: string): Promise<void> {
    await this.assertMember(workspaceId, userId);
    await this.db.transaction(async (tx) => {
      // Revoked rows stay (with their agent sessions) for history; verification ignores them.
      const [token] = await tx
        .update(apiTokens)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(apiTokens.id, tokenId),
            eq(apiTokens.workspaceId, workspaceId),
            eq(apiTokens.userId, userId),
            isNull(apiTokens.revokedAt),
          ),
        )
        .returning({ id: apiTokens.id, name: apiTokens.name, prefix: apiTokens.prefix });
      if (!token) throw new NotFoundError("No such token");
      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind: "user",
          action: "agent.token_revoke",
          target: token.id,
          meta: { name: token.name, prefix: token.prefix },
        },
        tx,
      );
    });
    await this.access.changed({ workspaceId, userId });
  }

  /** Verifies a presented token; failures per client are rate limited. */
  verify(secret: string, clientKey: string): Promise<VerifiedApiToken | null> {
    return this.verifier.verify(secret, clientKey);
  }

  private async assertMember(workspaceId: string, userId: string) {
    const role = await memberRole(this.db, workspaceId, userId);
    if (role === null) throw new ForbiddenError("Not a member of this workspace");
    return role;
  }
}
