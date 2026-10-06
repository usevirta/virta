import { afterEach, describe, expect, it, vi } from "vitest";
import { ERROR_RATE_LIMIT, installErrorReporting } from "./errors";
import type { FrameMessageBody } from "./messages";

type Scope = Window & typeof globalThis;

let iframe: HTMLIFrameElement | undefined;

/** A fresh window to install into, so the test page itself stays untouched. */
function freshWindow(): Scope {
  iframe = document.createElement("iframe");
  document.body.append(iframe);
  return iframe.contentWindow as Scope;
}

function setup() {
  const win = freshWindow();
  const original = vi.fn();
  win.console.error = original;
  const posted: FrameMessageBody[] = [];
  installErrorReporting(win, (body) => posted.push(body));
  return { win, original, posted };
}

afterEach(() => {
  iframe?.remove();
});

describe("installErrorReporting", () => {
  it("reports uncaught errors with message, stack and location", () => {
    const { win, posted } = setup();
    const error = new win.Error("boom");
    win.dispatchEvent(
      new win.ErrorEvent("error", {
        message: "Uncaught Error: boom",
        error,
        filename: "about:srcdoc",
        lineno: 3,
        colno: 9,
      }),
    );
    expect(posted).toEqual([
      {
        type: "error",
        kind: "error",
        message: "Uncaught Error: boom",
        stack: error.stack,
        source: "about:srcdoc",
        line: 3,
        column: 9,
      },
    ]);
  });

  it("ignores resource load errors", () => {
    const { win, posted } = setup();
    win.dispatchEvent(new win.Event("error"));
    expect(posted).toEqual([]);
  });

  it("reports unhandled rejections with non-Error and cyclic reasons", () => {
    const { win, posted } = setup();
    const cyclic: Record<string, unknown> = { id: 1 };
    cyclic.self = cyclic;
    for (const reason of ["nope", cyclic]) {
      const promise = win.Promise.resolve();
      win.dispatchEvent(new win.PromiseRejectionEvent("unhandledrejection", { promise, reason }));
    }
    expect(posted).toEqual([
      { type: "error", kind: "unhandledrejection", message: "Uncaught (in promise) nope" },
      {
        type: "error",
        kind: "unhandledrejection",
        message: 'Uncaught (in promise) {"id":1,"self":"[Circular]"}',
      },
    ]);
  });

  it("keeps console.error working and reports its arguments", () => {
    const { win, original, posted } = setup();
    const error = new win.Error("failed");
    win.console.error("Request", 404, error);
    expect(original).toHaveBeenCalledWith("Request", 404, error);
    expect(posted).toEqual([
      { type: "error", kind: "console", message: "Request 404 Error: failed", stack: error.stack },
    ]);
  });

  it("truncates long messages", () => {
    const { win, posted } = setup();
    win.console.error("x".repeat(10_000));
    const [report] = posted as Extract<FrameMessageBody, { type: "error" }>[];
    expect(report?.message.length).toBe(2000);
  });

  it("rate limits floods and reports the suppressed count", async () => {
    const { win, posted } = setup();
    for (let i = 0; i < ERROR_RATE_LIMIT + 25; i++) {
      win.console.error(`error ${i}`);
    }
    expect(posted).toHaveLength(ERROR_RATE_LIMIT);
    await vi.waitFor(() => expect(posted).toHaveLength(ERROR_RATE_LIMIT + 1), { timeout: 2000 });
    expect(posted.at(-1)).toEqual({ type: "errorsSuppressed", count: 25 });

    win.console.error("after the window");
    expect(posted.at(-1)).toMatchObject({ type: "error", message: "after the window" });
  });
});
