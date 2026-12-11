import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { MCP_SCOPES } from "@virta/schema";
import { API_TOKEN_EXPIRY_DAYS } from "@virta/schema/api-tokens";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { WorkspaceIdParam } from "../workspaces/workspaces.controller";
import { ApiTokensService, type ApiTokenDto, type CreatedApiTokenDto } from "./api-tokens.service";

export const API_TOKEN_NAME_MAX = 80;

export const CreateApiTokenBody = z.strictObject({
  name: z.string().trim().min(1).max(API_TOKEN_NAME_MAX),
  scopes: z
    .array(z.enum(MCP_SCOPES))
    .min(1)
    .max(MCP_SCOPES.length)
    .transform((scopes) => MCP_SCOPES.filter((scope) => scopes.includes(scope))),
  expiresInDays: z.literal(API_TOKEN_EXPIRY_DAYS).nullable(),
});

export const TokenIdParam = z.uuid();

@Controller("workspaces/:id/api-tokens")
export class ApiTokensController {
  constructor(@Inject(ApiTokensService) private readonly tokens: ApiTokensService) {}

  @Get()
  list(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<ApiTokenDto[]> {
    return this.tokens.list(id, userId);
  }

  @Post()
  @HttpCode(201)
  create(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @Body(new ZodValidationPipe(CreateApiTokenBody)) body: z.infer<typeof CreateApiTokenBody>,
    @CurrentUser() userId: string,
  ): Promise<CreatedApiTokenDto> {
    return this.tokens.create(id, userId, body);
  }

  @Delete(":tokenId")
  @HttpCode(204)
  async revoke(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @Param("tokenId", new ZodValidationPipe(TokenIdParam)) tokenId: string,
    @CurrentUser() userId: string,
  ): Promise<void> {
    await this.tokens.revoke(id, userId, tokenId);
  }
}
