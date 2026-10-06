import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function loadEnv(): NodeJS.ProcessEnv {
  for (const file of [".env", ".env.example"]) {
    const path = resolve(import.meta.dirname, "..", file);
    if (existsSync(path)) {
      process.loadEnvFile(path);
      break;
    }
  }
  return process.env;
}
