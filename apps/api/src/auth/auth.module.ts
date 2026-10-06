import { Global, Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { UsersModule } from "../users/users.module";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { MagicLinkService } from "./magic-link.service";
import { OriginCheckMiddleware } from "./origin-check.middleware";
import { RateLimiter } from "./rate-limiter";
import { SessionService } from "./session.service";

/** Global so `AuthGuard` can resolve sessions in any module that uses it. */
@Global()
@Module({
  imports: [UsersModule],
  controllers: [AuthController],
  providers: [SessionService, MagicLinkService, RateLimiter, AuthGuard],
  exports: [SessionService, AuthGuard],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(OriginCheckMiddleware).forRoutes("*path");
  }
}
