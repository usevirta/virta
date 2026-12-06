import { WebSocketStatus } from "@hocuspocus/provider";
import { describe, expect, it } from "vitest";
import { connectionStatus, failureOf, resolveCollabUrl } from "./provider";

describe("connectionStatus", () => {
  it.each([
    [WebSocketStatus.Disconnected, false, 0, "offline"],
    [WebSocketStatus.Disconnected, true, 0, "offline"],
    [WebSocketStatus.Disconnected, true, 3, "offline"],
    [WebSocketStatus.Connecting, false, 0, "connecting"],
    [WebSocketStatus.Connecting, true, 0, "connecting"],
    [WebSocketStatus.Connected, false, 0, "connecting"],
    [WebSocketStatus.Connected, true, 0, "synced"],
    [WebSocketStatus.Connected, true, 2, "syncing"],
  ] as const)("socket %s, synced %s, %i unsynced -> %s", (socket, synced, unsynced, expected) => {
    expect(connectionStatus({ socket, synced, unsyncedChanges: unsynced })).toBe(expected);
  });
});

describe("resolveCollabUrl", () => {
  const page = { protocol: "http:", host: "localhost:5180" };

  it.each([
    ["dev default", { DEV: true }, page, "ws://localhost:3102"],
    [
      "configured absolute URL",
      { DEV: true, VITE_COLLAB_URL: "wss://c.example.com" },
      page,
      "wss://c.example.com",
    ],
    ["blank value falls back", { DEV: true, VITE_COLLAB_URL: "  " }, page, "ws://localhost:3102"],
    [
      "proxy path over http",
      { DEV: false, VITE_COLLAB_URL: "/collab" },
      page,
      "ws://localhost:5180/collab",
    ],
    [
      "proxy path over https",
      { DEV: false, VITE_COLLAB_URL: "/collab" },
      { protocol: "https:", host: "virta.example.com" },
      "wss://virta.example.com/collab",
    ],
    ["production default is the proxy path", { DEV: false }, page, "ws://localhost:5180/collab"],
  ])("%s", (_label, env, location, expected) => {
    expect(resolveCollabUrl(env, location)).toBe(expected);
  });
});

describe("failureOf", () => {
  it.each([
    ["schema_unsupported", "unsupported"],
    ["schema_version_readonly", "unsupported"],
    ["load_failed", "failed"],
    ["forbidden", null],
    ["unauthenticated", null],
  ] as const)("%s -> %s", (reason, expected) => {
    expect(failureOf(reason)).toBe(expected);
  });
});
