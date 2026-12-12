import { describe, expect, it } from "vitest";
import { actorOf, SYSTEM_ACTOR } from ".";

describe("actorOf", () => {
  it("records users with their id", () => {
    expect(actorOf({ actor: { kind: "user", userId: "u-1" } })).toEqual({
      actorId: "u-1",
      actorKind: "user",
    });
  });

  it("records agents with their session id", () => {
    expect(actorOf({ actor: { kind: "agent", userId: "u-1", agentSessionId: "s-1" } })).toEqual({
      actorId: "s-1",
      actorKind: "agent",
    });
  });

  it("records service connections and server-side changes as the system actor", () => {
    expect(actorOf({ actor: { kind: "service" } })).toEqual(SYSTEM_ACTOR);
    expect(actorOf({})).toEqual(SYSTEM_ACTOR);
    expect(actorOf(undefined)).toEqual(SYSTEM_ACTOR);
  });
});
