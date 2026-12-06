import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPresencePublisher,
  MAX_PRESENCE_NODES,
  PRESENCE_FIELD,
  PRESENCE_INTERVAL_MS,
  presenceColor,
  readPeers,
  type PresenceActor,
  type PresenceState,
} from "./presence";

const BOARD = "board0000001";
const NODE = "node00000001";

const maya: PresenceActor = {
  id: "user-maya",
  kind: "user",
  name: "Maya Lin",
  avatar: null,
  color: presenceColor("user", "user-maya"),
};

function stateOf(actor: PresenceActor, patch: Partial<PresenceState> = {}): PresenceState {
  return {
    actor,
    boardId: BOARD as PresenceState["boardId"],
    cursor: { x: 10, y: 20 },
    selection: { nodeIds: [], vid: null },
    viewport: { x: 0, y: 0, w: 1200, h: 800 },
    editing: null,
    spotlight: false,
    ...patch,
  };
}

/** A recording stand-in for the awareness: every published value, in order. */
function recorder() {
  const sent: unknown[] = [];
  return {
    sent,
    awareness: {
      setLocalStateField: (field: string, value: unknown) => {
        expect(field).toBe(PRESENCE_FIELD);
        sent.push(value);
      },
    },
  };
}

describe("presenceColor", () => {
  it("gives the same person color for the same id, on every call", () => {
    const ids = ["u-1", "u-2", "4f2c1d9e-0000-4000-8000-000000000000", "maya", "théo"];
    for (const id of ids) {
      const color = presenceColor("user", id);
      expect(["c1", "c2", "c3"]).toContain(color);
      expect(presenceColor("user", id)).toBe(color);
    }
  });

  it("spreads people over the three collaborator colors", () => {
    const colors = new Set(
      Array.from({ length: 30 }, (_, i) => presenceColor("user", `user-${i}`)),
    );
    expect([...colors].sort()).toEqual(["c1", "c2", "c3"]);
  });

  it("always uses the agent color for agents", () => {
    expect(presenceColor("agent", "user-maya")).toBe("agent");
    expect(presenceColor("agent", "session-1")).toBe("agent");
  });
});

describe("readPeers", () => {
  it("returns valid peers ordered by client id, without this client", () => {
    const theo: PresenceActor = { ...maya, id: "user-theo", name: "Theo", color: "c2" };
    const states = new Map<number, Record<string, unknown>>([
      [30, { [PRESENCE_FIELD]: stateOf(theo) }],
      [10, { [PRESENCE_FIELD]: stateOf(maya) }],
      [20, { [PRESENCE_FIELD]: stateOf(maya) }],
    ]);
    const peers = readPeers(states, 20);
    expect(peers.map((peer) => peer.clientId)).toEqual([10, 30]);
    expect(peers[1]).toMatchObject({ clientId: 30, actor: { name: "Theo" }, cursor: { x: 10 } });
  });

  it("ignores malformed peer states", () => {
    const valid = stateOf(maya);
    const malformed: unknown[] = [
      undefined,
      null,
      "presence",
      {},
      { ...valid, actor: { ...maya, name: "  " } },
      { ...valid, actor: { ...maya, kind: "robot" } },
      // A person may not wear the agent color, nor an agent a person color.
      { ...valid, actor: { ...maya, color: "agent" } },
      { ...valid, actor: { ...maya, kind: "agent", color: "c1" } },
      { ...valid, boardId: "not a board id" },
      { ...valid, cursor: { x: "1", y: 2 } },
      { ...valid, cursor: { x: Number.NaN, y: 2 } },
      { ...valid, selection: { nodeIds: ["bad"], vid: null } },
      { ...valid, selection: { nodeIds: [], vid: "abcd1234" } },
      { ...valid, selection: { nodeIds: [NODE, NODE], vid: "abcd1234" } },
      { ...valid, viewport: { x: 0, y: 0, w: -1, h: 10 } },
      { ...valid, editing: { kind: "page", id: "nope" } },
      { ...valid, spotlight: "yes" },
    ];
    const states = new Map<number, Record<string, unknown>>(
      malformed.map((presence, index) => [index + 1, { [PRESENCE_FIELD]: presence }]),
    );
    states.set(100, { user: { name: "Code editor only" } });
    states.set(200, { [PRESENCE_FIELD]: valid });
    expect(readPeers(states, 0).map((peer) => peer.clientId)).toEqual([200]);
  });

  it("accepts an element selected inside one frame and an editing target", () => {
    const state = stateOf(maya, {
      selection: { nodeIds: [NODE as never], vid: "abcd1234" as never },
      editing: { kind: "page", id: "page00000001" as never },
      spotlight: true,
    });
    const peers = readPeers(new Map([[5, { [PRESENCE_FIELD]: state }]]), 1);
    expect(peers).toEqual([{ ...state, clientId: 5 }]);
  });
});

describe("createPresencePublisher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("publishes the initial state at once", () => {
    const { sent, awareness } = recorder();
    createPresencePublisher(awareness, maya);
    expect(sent).toEqual([
      {
        actor: maya,
        boardId: null,
        cursor: null,
        selection: { nodeIds: [], vid: null },
        viewport: null,
        editing: null,
        spotlight: false,
      },
    ]);
  });

  it("throttles cursor updates to about 20 per second and always sends the last one", () => {
    const { sent, awareness } = recorder();
    const publisher = createPresencePublisher(awareness, maya);
    // A pointer moving every 5 ms for one second: 200 positions.
    for (let i = 1; i <= 200; i++) {
      vi.advanceTimersByTime(5);
      publisher.update({ cursor: { x: i, y: i } });
    }
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    const cursors = sent.slice(1).map((value) => (value as PresenceState).cursor);
    expect(cursors.length).toBeGreaterThanOrEqual(19);
    expect(cursors.length).toBeLessThanOrEqual(21);
    expect(cursors.at(-1)).toEqual({ x: 200, y: 200 });
  });

  it("merges the changes made within one interval into one update", () => {
    const { sent, awareness } = recorder();
    const publisher = createPresencePublisher(awareness, maya);
    publisher.update({ cursor: { x: 1, y: 1 } });
    publisher.update({ boardId: BOARD as PresenceState["boardId"] });
    publisher.update({ spotlight: true });
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ cursor: { x: 1, y: 1 }, boardId: BOARD, spotlight: true });
    // After a quiet interval the next change goes out immediately.
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    publisher.update({ spotlight: false });
    expect(sent).toHaveLength(3);
  });

  it("truncates very large selections and clears the presence on destroy", () => {
    const { sent, awareness } = recorder();
    const publisher = createPresencePublisher(awareness, maya);
    const nodeIds = Array.from({ length: MAX_PRESENCE_NODES + 5 }, () => NODE as never);
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    publisher.update({ selection: { nodeIds, vid: null } });
    expect(publisher.getState().selection.nodeIds).toHaveLength(MAX_PRESENCE_NODES);
    publisher.update({ cursor: { x: 5, y: 5 } });
    publisher.destroy();
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    expect(sent.at(-1)).toBeNull();
    publisher.update({ cursor: { x: 6, y: 6 } });
    vi.advanceTimersByTime(PRESENCE_INTERVAL_MS);
    expect(sent.at(-1)).toBeNull();
  });
});
