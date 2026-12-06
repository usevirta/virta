import { Module } from "@nestjs/common";
import { DocFlushService } from "./doc-flush.service";

/** Internal requests to the collab servers. */
@Module({
  providers: [DocFlushService],
  exports: [DocFlushService],
})
export class CollabModule {}
