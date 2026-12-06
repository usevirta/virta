import { Inject, Injectable, Logger } from "@nestjs/common";
import { publishAccessChanged, type AccessChangedEvent } from "@virta/schema/access-events";
import { REDIS } from "../redis/redis.module";
import type { Redis } from "ioredis";

/**
 * Tells live collab connections to re-authorize after a change that may alter someone's access.
 * Call it after the change is committed, never inside a transaction, or the collab server could
 * re-read the old state. A failed publish is logged and swallowed: the change itself succeeded,
 * and the collab server's periodic re-check bounds how long a missed event keeps old access.
 */
@Injectable()
export class AccessEventsService {
  private readonly logger = new Logger(AccessEventsService.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async changed(event: AccessChangedEvent): Promise<void> {
    try {
      await publishAccessChanged(this.redis, event);
    } catch (error) {
      this.logger.warn(
        `Publishing an access change failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
