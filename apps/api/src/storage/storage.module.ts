import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { ObjectStorage } from "@virta/schema/storage";
import { CONFIG, type Config } from "../config/config";

/** The asset bucket (`ObjectStorage` from `@virta/schema/storage`, shared with the worker). */
export const STORAGE = Symbol("STORAGE");

class StorageLifecycle implements OnApplicationShutdown {
  constructor(@Inject(STORAGE) private readonly storage: ObjectStorage) {}

  onApplicationShutdown(): void {
    this.storage.close();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: STORAGE,
      inject: [CONFIG],
      useFactory: (config: Config) => ObjectStorage.fromEnv(config),
    },
    StorageLifecycle,
  ],
  exports: [STORAGE],
})
export class StorageModule {}
