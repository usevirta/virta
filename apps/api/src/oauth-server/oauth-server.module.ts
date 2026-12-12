import { Module } from "@nestjs/common";
import { AccessEventsModule } from "../access/access-events.module";
import { AuditModule } from "../audit/audit.module";
import { REDIS } from "../redis/redis.module";
import { CLIENT_METADATA_RESOLVER, createClientMetadataResolver } from "./client-metadata";
import {
  OAuthConsentController,
  OAuthGrantsController,
  OAuthServerController,
} from "./oauth-server.controller";
import { OAuthServerService } from "./oauth-server.service";
import type { Redis } from "ioredis";

@Module({
  imports: [AuditModule, AccessEventsModule],
  controllers: [OAuthServerController, OAuthConsentController, OAuthGrantsController],
  providers: [
    OAuthServerService,
    {
      provide: CLIENT_METADATA_RESOLVER,
      inject: [REDIS],
      useFactory: (redis: Redis) => createClientMetadataResolver(redis),
    },
  ],
})
export class OAuthServerModule {}
