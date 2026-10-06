import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { createDb, type Db } from "@virta/schema/db";
import { CONFIG, type Config } from "../config/config";

export const DB = Symbol("DB");

class DbLifecycle implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.$client.end();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: DB,
      inject: [CONFIG],
      useFactory: (config: Config) => createDb(config.DATABASE_URL),
    },
    DbLifecycle,
  ],
  exports: [DB],
})
export class DbModule {}
