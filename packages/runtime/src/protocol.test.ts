import { describe, expect, it } from "vitest";
import { isHostMessage } from "./messages";
import { hostMessage, MAX_RECTS, PROTOCOL_VERSION, readFrameMessage } from "./protocol";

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

describe("size and rects messages", () => {
  const base = { channel: "virta", v: PROTOCOL_VERSION, frameId: "f1" };
  const rect = { x: 0, y: 10.5, width: 100, height: 20 };
  const rects = {
    ...base,
    type: "rects",
    seq: null,
    rects: { a1b2c3d4: [rect] },
    truncated: false,
  };
  const read = (data: unknown) => readFrameMessage({ source: frame, data }, filter);

  it("accepts valid messages", () => {
    const size = { ...base, type: "size", width: 1280, height: 2400 };
    expect(read(size)).toEqual(size);
    expect(read(rects)).toEqual(rects);
    expect(read({ ...rects, seq: 4, rects: {}, truncated: true })).not.toBeNull();
  });

  it.each([
    ["fractional size", { ...base, type: "size", width: 1280, height: 10.5 }],
    ["negative size", { ...base, type: "size", width: 1280, height: -1 }],
    ["infinite rect", { ...rects, rects: { a: [{ ...rect, y: Infinity }] } }],
    ["empty rect list", { ...rects, rects: { a: [] } }],
    ["long vid", { ...rects, rects: { ["v".repeat(65)]: [rect] } }],
    ["string seq", { ...rects, seq: "1" }],
    [
      "too many rects",
      {
        ...rects,
        rects: { a: Array.from({ length: MAX_RECTS }, () => rect), b: [rect] },
      },
    ],
  ])("rejects %s", (_label, data) => {
    expect(read(data)).toBeNull();
  });
});

describe("host messages", () => {
  it("builds messages the runtime guard accepts", () => {
    const init = hostMessage("f1", { type: "init" });
    expect(init).toEqual({ channel: "virta", v: PROTOCOL_VERSION, type: "init", frameId: "f1" });
    expect(isHostMessage(init)).toBe(true);
    expect(isHostMessage(hostMessage("f1", { type: "ping", seq: 3 }))).toBe(true);
    expect(isHostMessage(hostMessage("f1", { type: "requestRects", seq: 1 }))).toBe(true);
    expect(isHostMessage(hostMessage("f1", { type: "subscribeRects", enabled: true }))).toBe(true);
    expect(isHostMessage(hostMessage("f1", { type: "replaceSheet", id: "page", css: "a{}" }))).toBe(
      true,
    );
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
