import { Global, Module } from "@nestjs/common";
import { AccessEventsService } from "./access-events.service";

/** Global so every module that changes access can publish without importing this one. */
@Global()
@Module({ providers: [AccessEventsService], exports: [AccessEventsService] })
export class AccessEventsModule {}
