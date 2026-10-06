import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { JsonLogger } from "./common/json-logger";
import { ConfigError, loadConfig } from "./config/config";

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create(AppModule, { logger: new JsonLogger(config.LOG_LEVEL) });
  app.enableShutdownHooks();
  await app.listen(config.API_PORT, "0.0.0.0");
}

bootstrap().catch((error: unknown) => {
  const message =
    error instanceof ConfigError
      ? error.message
      : error instanceof Error
        ? error.stack
        : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
