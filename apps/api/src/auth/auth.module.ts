import {
  Global,
  Module,
  RequestMethod,
  type MiddlewareConsumer,
  type NestModule,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuditModule } from "../audit/audit.module";
import { CONFIG, type Config } from "../config/config";
import { UsersModule } from "../users/users.module";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { MagicLinkService } from "./magic-link.service";
import { OAUTH_FETCH, OAUTH_PROVIDERS, type OAuthFetch } from "./oauth/oauth-provider";
import { OAuthController } from "./oauth/oauth.controller";
import { createOAuthProviders, OAuthService } from "./oauth/oauth.service";
import { OriginCheckMiddleware } from "./origin-check.middleware";
import { RateLimiter } from "./rate-limiter";
import { SessionService } from "./session.service";

/**
 * Global so `AuthGuard` can resolve sessions in any module. The guard is also the application-wide
 * `APP_GUARD`: every route requires a session unless it is marked `@Public()`.
 */
@Global()
@Module({
  imports: [UsersModule, AuditModule],
  controllers: [AuthController, OAuthController],
  providers: [
    SessionService,
    MagicLinkService,
    RateLimiter,
    AuthGuard,
    { provide: APP_GUARD, useExisting: AuthGuard },
    OAuthService,
    { provide: OAUTH_FETCH, useValue: ((input, init) => fetch(input, init)) satisfies OAuthFetch },
    {
      provide: OAUTH_PROVIDERS,
      inject: [CONFIG, OAUTH_FETCH],
      useFactory: (config: Config, fetchFn: OAuthFetch) => createOAuthProviders(config, fetchFn),
    },
  ],
  exports: [SessionService, AuthGuard, MagicLinkService, RateLimiter],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // The OAuth token and revocation endpoints take no cookies, so cross-origin calls from
    // browser-based MCP clients carry no ambient authority.
    consumer
      .apply(OriginCheckMiddleware)
      .exclude(
        { path: "oauth/token", method: RequestMethod.POST },
        { path: "oauth/revoke", method: RequestMethod.POST },
        { path: "oauth/register", method: RequestMethod.POST },
      )
      .forRoutes("*path");
  }
}
