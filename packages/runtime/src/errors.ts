import {
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_ERROR_SOURCE_LENGTH,
  MAX_ERROR_STACK_LENGTH,
} from "./messages";
import type { FrameMessageBody } from "./messages";

/** At most this many error reports per window; the rest are counted and reported as one. */
export const ERROR_RATE_LIMIT = 10;
export const ERROR_RATE_WINDOW_MS = 1000;

type ErrorReport = Extract<FrameMessageBody, { type: "error" }>;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Works across realms, unlike `instanceof`. */
function isError(value: unknown): value is Error {
  return value instanceof Error || Object.prototype.toString.call(value) === "[object Error]";
}

function stringify(value: object): string {
  const seen = new WeakSet<object>();
  const json = JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") {
      return `${item}n`;
    }
    if (typeof item === "object" && item !== null) {
      if (seen.has(item)) {
        return "[Circular]";
      }
      seen.add(item);
    }
    return item;
  });
  return json ?? Object.prototype.toString.call(value);
}

/** A readable, never-throwing description of any thrown or logged value. */
export function describeValue(value: unknown): string {
  try {
    if (isError(value)) {
      return `${value.name}: ${value.message}`;
    }
    if (typeof value === "string") {
      return value;
    }
    if (typeof value === "object" && value !== null) {
      return stringify(value);
    }
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function stackOf(value: unknown): string | undefined {
  try {
    const stack = isError(value) ? value.stack : undefined;
    return typeof stack === "string" ? truncate(stack, MAX_ERROR_STACK_LENGTH) : undefined;
  } catch {
    return undefined;
  }
}

function report(
  kind: ErrorReport["kind"],
  message: string,
  error: unknown,
  extra: Pick<ErrorReport, "source" | "line" | "column"> = {},
): ErrorReport {
  const stack = stackOf(error);
  return {
    type: "error",
    kind,
    message: truncate(message, MAX_ERROR_MESSAGE_LENGTH),
    ...(stack === undefined ? {} : { stack }),
    ...extra,
  };
}

/**
 * Reports uncaught exceptions, unhandled rejections and `console.error` calls of the page to the
 * host. Native behaviour is kept: the browser still logs errors and the original `console.error`
 * still runs. Floods are rate limited.
 */
export function installErrorReporting(win: Window, post: (body: FrameMessageBody) => void) {
  const scope = win as Window & typeof globalThis;
  // Captured now: page scripts or snapshots may replace clocks and timers later.
  const now = scope.Date.now.bind(scope.Date);
  const setTimer = scope.setTimeout.bind(scope);
  const ErrorEventClass = scope.ErrorEvent;

  let windowStart = 0;
  let sent = 0;
  let suppressed = 0;
  let flushScheduled = false;

  const emit = (body: ErrorReport): void => {
    const time = now();
    if (time - windowStart >= ERROR_RATE_WINDOW_MS) {
      windowStart = time;
      sent = 0;
    }
    if (sent < ERROR_RATE_LIMIT) {
      sent++;
      post(body);
      return;
    }
    suppressed++;
    if (!flushScheduled) {
      flushScheduled = true;
      setTimer(
        () => {
          flushScheduled = false;
          post({ type: "errorsSuppressed", count: suppressed });
          suppressed = 0;
        },
        windowStart + ERROR_RATE_WINDOW_MS - time,
      );
    }
  };

  // Bubble phase on the window: script errors, not resource load errors (which do not bubble).
  win.addEventListener("error", (event) => {
    if (!(event instanceof ErrorEventClass)) {
      return;
    }
    const message =
      typeof event.message === "string" && event.message !== ""
        ? event.message
        : describeValue(event.error);
    const extra: Pick<ErrorReport, "source" | "line" | "column"> = {};
    if (event.filename) {
      extra.source = truncate(event.filename, MAX_ERROR_SOURCE_LENGTH);
    }
    if (event.lineno > 0) {
      extra.line = event.lineno;
    }
    if (event.colno > 0) {
      extra.column = event.colno;
    }
    emit(report("error", message, event.error, extra));
  });

  win.addEventListener("unhandledrejection", (event) => {
    const reason: unknown = event.reason;
    emit(report("unhandledrejection", `Uncaught (in promise) ${describeValue(reason)}`, reason));
  });

  const console = scope.console;
  const originalError = console.error;
  let reporting = false;
  console.error = (...args: unknown[]) => {
    originalError.apply(console, args);
    if (reporting) {
      return;
    }
    reporting = true;
    try {
      const error = args.find(isError);
      emit(report("console", args.map(describeValue).join(" "), error));
    } finally {
      reporting = false;
    }
  };
  return (message: string) => emit(report("warning", message, undefined));
}
