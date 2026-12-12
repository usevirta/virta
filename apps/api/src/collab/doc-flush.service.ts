import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { DocFlushClient } from "@virta/schema/doc-flush/client";
import { CONFIG, type Config } from "../config/config";
import { REDIS } from "../redis/redis.module";
import type { Redis } from "ioredis";

export { DocFlushError } from "@virta/schema/doc-flush/client";

@Injectable()
export class DocFlushService extends DocFlushClient implements OnApplicationShutdown {
  constructor(@Inject(REDIS) redis: Redis, @Inject(CONFIG) config: Config) {
    const logger = new Logger(DocFlushService.name);
    super(redis, config.REDIS_KEY_PREFIX, config.COLLAB_FLUSH_TIMEOUT_MS, (message) =>
      logger.warn(message),
    );
  }

  onApplicationShutdown(): Promise<void> {
    return this.close();
  }
}
