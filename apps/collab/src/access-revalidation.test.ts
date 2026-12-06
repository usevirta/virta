import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AccessRevalidation,
  concerns,
  type AccessRevalidationSubscriber,
  type AccessScope,
} from "./access-revalidation";
import type { ConnectionContext } from "./auth";
import type { SocketGate } from "./socket-gate";

const alice = "0b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50";
const bob = "1b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50";
const projectId = "6f1c2d3e-4f50-4a8e-9a3b-0b0f0f0e4a52";
const otherProject = "7f1c2d3e-4f50-4a8e-9a3b-0b0f0f0e4a52";
const workspaceId = "8f1c2d3e-4f50-4a8e-9a3b-0b0f0f0e4a52";
const otherWorkspace = "9f1c2d3e-4f50-4a8e-9a3b-0b0f0f0e4a52";

const scope = (overrides: Partial<AccessScope> = {}): AccessScope => ({
  userId: alice,
  workspaceId,
  projectId,
  ...overrides,
});

describe("concerns", () => {
  it.each([
    ["the user's own event", scope(), { userId: alice }, true],
    ["another user's event", scope(), { userId: bob }, false],
    [
      "a user event wins over the project",
      scope(),
      { userId: alice, projectId: otherProject },
      true,
    ],
    ["the project's event", scope(), { projectId }, true],
    ["another project's event", scope(), { projectId: otherProject }, false],
    ["a project library on its project's event", scope({ projectId }), { projectId }, true],
    ["a workspace library on a project event", scope({ projectId: null }), { projectId }, false],
    ["its workspace's event", scope(), { workspaceId }, true],
    ["another workspace's event", scope(), { workspaceId: otherWorkspace }, false],
    ["a lost-events marker", scope(), null, true],
  ] as const)("%s", (_label, target, event, expected) => {
    expect(concerns(target, event)).toBe(expected);
  });
});

describe("periodic re-check", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const subscriber = () =>
    Object.assign(new EventEmitter(), {
      subscribe: () => Promise.resolve(),
      unsubscribe: () => Promise.resolve(),
    }) as unknown as AccessRevalidationSubscriber;

  const gate = {
    readyState: 1,
    hold: () => undefined,
    release: () => undefined,
  } as unknown as SocketGate;

  const connection = (sessionId: string): ConnectionContext => ({
    actor: { kind: "user", userId: alice },
    docId: "9f1c2d3e-4f50-4a8e-9a3b-0b0f0f0e4a52",
    docKind: "project",
    owner: { kind: "project", projectId },
    role: "editor",
    canWrite: true,
    sessionId,
    scope: { workspaceId, projectId },
  });

  it("spreads the checks of connections opened together over the interval", async () => {
    vi.useFakeTimers();
    const randoms = [0, 0.5, 0.99];
    vi.spyOn(Math, "random").mockImplementation(() => randoms.shift() ?? 0);
    const started: number[] = [];
    const access = new AccessRevalidation({
      check: () => {
        started.push(Date.now());
        return Promise.resolve({ ok: true, role: "editor", canWrite: true });
      },
      subscriber: subscriber(),
      locks: { reapply: () => Promise.resolve() },
      intervalMs: 60_000,
      deadlineMs: 120_000,
      maxFailures: 3,
      log: () => undefined,
    });
    await access.start();
    const openedAt = Date.now();
    for (const sessionId of ["a", "b", "c"]) {
      access.register(connection(sessionId), {
        ...access.opening(),
        config: { readOnly: false, isAuthenticated: false },
        gate,
        address: "doc",
      });
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(started.map((time) => time - openedAt)).toEqual([46_000, 53_000, 60_000]);
    await access.stop();
  });
});
