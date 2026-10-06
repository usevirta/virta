import { type LogLevel, type LoggerService } from "@nestjs/common";

const LEVELS = ["debug", "info", "warn", "error"] as const;
type Level = (typeof LEVELS)[number];

const NEST_TO_LEVEL: Record<LogLevel, Level> = {
  verbose: "debug",
  debug: "debug",
  log: "info",
  warn: "warn",
  error: "error",
  fatal: "error",
};

type Sink = (line: string) => void;

/** Structured JSON logger: one JSON object per line, errors and warnings on stderr. */
export class JsonLogger implements LoggerService {
  constructor(
    private readonly minLevel: Level = "info",
    private readonly out: Sink = (line) => process.stdout.write(`${line}\n`),
    private readonly err: Sink = (line) => process.stderr.write(`${line}\n`),
  ) {}

  log(message: unknown, ...rest: unknown[]) {
    this.write("log", message, rest);
  }
  error(message: unknown, ...rest: unknown[]) {
    this.write("error", message, rest);
  }
  warn(message: unknown, ...rest: unknown[]) {
    this.write("warn", message, rest);
  }
  debug(message: unknown, ...rest: unknown[]) {
    this.write("debug", message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]) {
    this.write("verbose", message, rest);
  }
  fatal(message: unknown, ...rest: unknown[]) {
    this.write("fatal", message, rest);
  }

  private write(nestLevel: LogLevel, message: unknown, rest: unknown[]) {
    const level = NEST_TO_LEVEL[nestLevel];
    if (LEVELS.indexOf(level) < LEVELS.indexOf(this.minLevel)) return;

    const fields: Record<string, unknown> =
      typeof message === "object" && message !== null && !(message instanceof Error)
        ? { ...message }
        : { msg: message instanceof Error ? message.message : String(message) };
    const context = rest.filter((item): item is string => typeof item === "string").at(-1);
    const line = JSON.stringify({
      level,
      time: new Date().toISOString(),
      ...(context ? { context } : {}),
      ...fields,
    });
    (level === "error" || level === "warn" ? this.err : this.out)(line);
  }
}
