import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { OPT_IN_SCOPES } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { Public } from "../auth/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { WorkspaceIdParam } from "../workspaces/workspaces.controller";
import { OAuthProtocolError } from "./oauth-errors";
import {
  AuthorizeQuery,
  OAuthServerService,
  type AuthorizationRequestDto,
  type OAuthGrantDto,
} from "./oauth-server.service";
import type { Request, Response } from "express";

export const RequestIdParam = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const GrantIdParam = z.uuid();
export const ApproveBody = z.strictObject({
  workspaceId: z.uuid(),
  approved: z.array(z.enum(OPT_IN_SCOPES)).max(OPT_IN_SCOPES.length).optional(),
});

/**
 * Endpoints MCP clients call directly (metadata, token, revocation, registration) carry no
 * cookies, so any origin may read them; preflights are answered the same way (common/http.ts).
 * The API's other CORS and CSRF rules are for the web app.
 */
function openToClients(res: Response): void {
  res.setHeader("access-control-allow-origin", "*");
  res.removeHeader("access-control-allow-credentials");
  res.setHeader("cache-control", "no-store");
}

function sendOAuthError(res: Response, error: unknown): void {
  if (!(error instanceof OAuthProtocolError)) throw error;
  res
    .status(error.error === "invalid_client" ? HttpStatus.UNAUTHORIZED : HttpStatus.BAD_REQUEST)
    .json({ error: error.error, error_description: error.description });
}

/** The OAuth protocol endpoints: public, answered in the OAuth formats. */
@Public()
@Controller()
export class OAuthServerController {
  constructor(@Inject(OAuthServerService) private readonly oauth: OAuthServerService) {}

  @Get(".well-known/oauth-authorization-server")
  metadata(@Res() res: Response): void {
    openToClients(res);
    res.json(this.oauth.metadata());
  }

  /** Browser entry point: on to the consent screen, or back to the client with an error. */
  @Get("oauth/authorize")
  async authorize(
    @Query(new ZodValidationPipe(AuthorizeQuery)) query: AuthorizeQuery,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { location } = await this.oauth.authorize(query, req.ip ?? "");
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.redirect(HttpStatus.SEE_OTHER, location);
  }

  @Post("oauth/token")
  async token(@Body() body: unknown, @Res() res: Response): Promise<void> {
    openToClients(res);
    res.setHeader("pragma", "no-cache");
    try {
      res.status(HttpStatus.OK).json(await this.oauth.token(body));
    } catch (error) {
      sendOAuthError(res, error);
    }
  }

  /** Dynamic Client Registration (RFC 7591). */
  @Post("oauth/register")
  async register(@Body() body: unknown, @Req() req: Request, @Res() res: Response): Promise<void> {
    openToClients(res);
    try {
      // The body was read within MAX_REGISTRATION_BYTES before parsing (registration-body.ts).
      res.status(HttpStatus.CREATED).json(await this.oauth.register(body, req.ip ?? ""));
    } catch (error) {
      sendOAuthError(res, error);
    }
  }

  @Post("oauth/revoke")
  async revoke(@Body() body: unknown, @Res() res: Response): Promise<void> {
    openToClients(res);
    try {
      await this.oauth.revokeToken(body);
      res.status(HttpStatus.OK).end();
    } catch (error) {
      sendOAuthError(res, error);
    }
  }
}

/** The consent screen's calls, with the signed-in user's session. */
@Controller("oauth/requests")
export class OAuthConsentController {
  constructor(@Inject(OAuthServerService) private readonly oauth: OAuthServerService) {}

  @Get(":id")
  describe(
    @Param("id", new ZodValidationPipe(RequestIdParam)) id: string,
  ): Promise<AuthorizationRequestDto> {
    return this.oauth.describeRequest(id);
  }

  @Post(":id/approve")
  @HttpCode(HttpStatus.OK)
  approve(
    @Param("id", new ZodValidationPipe(RequestIdParam)) id: string,
    @Body(new ZodValidationPipe(ApproveBody)) body: z.infer<typeof ApproveBody>,
    @CurrentUser() userId: string,
  ): Promise<{ redirectTo: string }> {
    return this.oauth.approve(id, userId, body.workspaceId, body.approved);
  }

  @Post(":id/deny")
  @HttpCode(HttpStatus.OK)
  deny(
    @Param("id", new ZodValidationPipe(RequestIdParam)) id: string,
    @CurrentUser() _userId: string,
  ): Promise<{ redirectTo: string }> {
    return this.oauth.deny(id);
  }
}

/** Clients the signed-in user authorized in a workspace ("MCP access" tab). */
@Controller("workspaces/:id/oauth-grants")
export class OAuthGrantsController {
  constructor(@Inject(OAuthServerService) private readonly oauth: OAuthServerService) {}

  @Get()
  list(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<OAuthGrantDto[]> {
    return this.oauth.listGrants(id, userId);
  }

  @Delete(":grantId")
  @HttpCode(HttpStatus.NO_CONTENT)
  disconnect(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @Param("grantId", new ZodValidationPipe(GrantIdParam)) grantId: string,
    @CurrentUser() userId: string,
  ): Promise<void> {
    return this.oauth.disconnect(id, userId, grantId);
  }
}
