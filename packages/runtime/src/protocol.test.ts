import { describe, expect, it } from "vitest";
import { isHostMessage } from "./messages";
import { hostMessage, PROTOCOL_VERSION, readFrameMessage } from "./protocol";

const frame = { name: "frame window" } as unknown as MessageEventSource;
const other = { name: "other window" } as unknown as MessageEventSource;
const filter = { source: frame, frameId: "f1" };

const error = {
  channel: "virta",
  v: PROTOCOL_VERSION,
  type: "error",
  frameId: "f1",
  kind: "error",
  message: "Uncaught Error: boom",
  stack: "Error: boom\n    at about:srcdoc:1:7",
  line: 1,
  column: 7,
};

describe("readFrameMessage", () => {
  it("accepts a valid message from the expected frame", () => {
    expect(readFrameMessage({ source: frame, data: error }, filter)).toEqual(error);
  });

  it("accepts ready before a frame id exists", () => {
    const ready = { channel: "virta", v: PROTOCOL_VERSION, type: "ready", frameId: null };
    expect(readFrameMessage({ source: frame, data: ready }, filter)).toEqual(ready);
  });

  it("ignores messages from an unexpected source", () => {
    expect(readFrameMessage({ source: other, data: error }, filter)).toBeNull();
    expect(readFrameMessage({ source: null, data: error }, filter)).toBeNull();
    expect(
      readFrameMessage({ source: frame, data: error }, { ...filter, source: null }),
    ).toBeNull();
  });

  it("ignores messages for another frame id", () => {
    expect(
      readFrameMessage({ source: frame, data: { ...error, frameId: "f2" } }, filter),
    ).toBeNull();
  });

  it.each([
    ["foreign data", "hello"],
    ["missing channel", { ...error, channel: undefined }],
    ["other version", { ...error, v: PROTOCOL_VERSION + 1 }],
    ["unknown type", { ...error, type: "explode" }],
    ["oversized message", { ...error, message: "x".repeat(5000) }],
    ["bad kind", { ...error, kind: "fatal" }],
  ])("ignores invalid messages: %s", (_label, data) => {
    expect(readFrameMessage({ source: frame, data }, filter)).toBeNull();
  });
});

describe("host messages", () => {
  it("builds messages the runtime guard accepts", () => {
    const init = hostMessage("f1", { type: "init" });
    expect(init).toEqual({ channel: "virta", v: PROTOCOL_VERSION, type: "init", frameId: "f1" });
    expect(isHostMessage(init)).toBe(true);
    expect(isHostMessage(hostMessage("f1", { type: "ping", seq: 3 }))).toBe(true);
  });

  it.each([
    ["null", null],
    ["string", "init"],
    ["other channel", { channel: "x", v: PROTOCOL_VERSION, type: "init", frameId: "f1" }],
    ["other version", { channel: "virta", v: 2, type: "init", frameId: "f1" }],
    ["empty frame id", { channel: "virta", v: PROTOCOL_VERSION, type: "init", frameId: "" }],
    ["no type", { channel: "virta", v: PROTOCOL_VERSION, frameId: "f1" }],
  ])("runtime guard rejects %s", (_label, data) => {
    expect(isHostMessage(data)).toBe(false);
  });
});
