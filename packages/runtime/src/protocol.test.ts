import { describe, expect, it } from "vitest";
import { isHostMessage } from "./messages";
import {
  hostMessage,
  MAX_DOWNLOAD_BYTES,
  MAX_INSPECTED_ATTRIBUTES,
  MAX_INSPECTED_LENGTH,
  MAX_INSPECTED_PROPERTIES,
  MAX_RECORDED_KEY_LENGTH,
  MAX_RECORDED_SELECTOR_LENGTH,
  MAX_RECORDED_TEXT_LENGTH,
  MAX_RECORDED_VALUES,
  MAX_RECTS,
  MAX_SNAPSHOT_REASON_LENGTH,
  MAX_SNAPSHOT_REPAIRS,
  MAX_TAG_LENGTH,
  MAX_THUMBNAIL_LENGTH,
  MAX_VID_LENGTH,
  PROTOCOL_VERSION,
  readFrameMessage,
  RecordedAction,
  thumbnailSize,
  utf8Length,
} from "./protocol";
import {
  pngHeader,
  webpExtendedHeader,
  webpLosslessHeader,
  webpLossyHeader,
} from "./test/thumbnail-fixtures";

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

describe("download messages", () => {
  const download = {
    channel: "virta",
    v: PROTOCOL_VERSION,
    frameId: "f1",
    type: "download",
    name: "card.png",
    mime: "image/png",
    data: new ArrayBuffer(8),
  };
  const read = (fields: Record<string, unknown>) =>
    readFrameMessage({ source: frame, data: { ...download, ...fields } }, filter);

  it("accepts buffers up to and including the file size limit", () => {
    expect(read({})).toEqual(download);
    expect(read({ name: "", mime: "", data: new ArrayBuffer(MAX_DOWNLOAD_BYTES) })).not.toBeNull();
    expect(read({ data: new ArrayBuffer(MAX_DOWNLOAD_BYTES + 1) })).toBeNull();
  });

  it.each([
    ["a missing name", { name: undefined }],
    ["a non-string MIME type", { mime: 1 }],
    ["a typed array", { data: new Uint8Array(8) }],
    ["a buffer lookalike", { data: { byteLength: 8 } }],
  ])("rejects %s", (_label, fields) => {
    expect(read(fields)).toBeNull();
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

/** The same bytes under another image type. */
const swapType = (url: string, type: "png" | "webp") =>
  url.replace(/^data:image\/(png|webp);/, `data:image/${type};`);
/** The first `bytes` bytes of an image data URL. */
function truncate(url: string, bytes: number): string {
  const [prefix, body = ""] = url.split(",");
  return `${prefix},${btoa(atob(body).slice(0, bytes))}`;
}

describe("thumbnail messages", () => {
  const base = { channel: "virta", v: PROTOCOL_VERSION, frameId: "f1", type: "thumbnail", seq: 2 };
  const read = (data: unknown) => readFrameMessage({ source: frame, data }, filter);

  it.each([
    ["png", pngHeader(1024, 768)],
    ["lossy webp", webpLossyHeader(800, 600)],
    ["lossless webp", webpLosslessHeader(1024, 4096)],
    ["extended webp", webpExtendedHeader(320, 8192)],
  ])("accepts a bounded %s bitmap", (_label, image) => {
    expect(read({ ...base, image })).toEqual({ ...base, image });
  });

  it.each([
    ["an html document", "data:text/html;base64,PGh0bWw+"],
    ["a remote url", "https://example.com/a.png"],
    [
      "an svg, which carries the page DOM",
      "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C%2Fsvg%3E",
    ],
    ["a base64 svg", "data:image/svg+xml;base64,PHN2Zz4="],
    ["a png prefix over other bytes", "data:image/png;base64,PHN2Zz4="],
    ["a header cut short", "data:image/webp;base64,UklGRg=="],
    ["invalid base64", pngHeader(10, 10).slice(0, -4) + "!!!!"],
    ["a bitmap too wide", pngHeader(1025, 10)],
    ["a bitmap too tall", webpExtendedHeader(10, 8193)],
    ["a bitmap over the pixel budget", webpLosslessHeader(1024, 8192)],
    ["an empty bitmap", pngHeader(0, 10)],
    ["a png type over a webp header", swapType(webpLossyHeader(10, 10), "png")],
    ["a webp type over a png header", swapType(pngHeader(10, 10), "webp")],
    ["a png header cut short", truncate(pngHeader(10, 10), 24)],
    ["a lossy webp header cut short", truncate(webpLossyHeader(10, 10), 27)],
    ["a lossless webp header cut short", truncate(webpLosslessHeader(10, 10), 21)],
    ["an extended webp header cut short", truncate(webpExtendedHeader(10, 10), 24)],
    ["an image over the size limit", pngHeader(10, 10) + "A".repeat(MAX_THUMBNAIL_LENGTH)],
  ])("rejects %s", (_label, image) => {
    expect(read({ ...base, image })).toBeNull();
  });

  it("reads the bitmap size from the header", () => {
    expect(thumbnailSize(pngHeader(3, 2))).toEqual({ width: 3, height: 2 });
    expect(thumbnailSize(webpLossyHeader(5, 7))).toEqual({ width: 5, height: 7 });
    expect(thumbnailSize(webpLosslessHeader(9, 11))).toEqual({ width: 9, height: 11 });
    expect(thumbnailSize(webpExtendedHeader(13, 17))).toEqual({ width: 13, height: 17 });
    expect(thumbnailSize(42)).toBeNull();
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
    expect(isHostMessage(hostMessage("f1", { type: "capture", seq: 1 }))).toBe(true);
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

describe("edit mode messages", () => {
  const base = { channel: "virta", v: PROTOCOL_VERSION, frameId: "f1" };
  const selected = {
    ...base,
    type: "elementSelected",
    vid: "a1b2c3d4",
    rect: { x: 0, y: 60, width: 400, height: 40 },
    tag: "p",
  };
  const read = (data: unknown) => readFrameMessage({ source: frame, data }, filter);

  it("accepts a selected element, with or without a vid, and escape", () => {
    expect(read(selected)).toEqual(selected);
    expect(read({ ...selected, vid: null })).not.toBeNull();
    expect(read({ ...base, type: "escape" })).not.toBeNull();
  });

  it.each([
    ["empty vid", { ...selected, vid: "" }],
    ["long vid", { ...selected, vid: "v".repeat(MAX_VID_LENGTH + 1) }],
    ["empty tag", { ...selected, tag: "" }],
    ["long tag", { ...selected, tag: "t".repeat(MAX_TAG_LENGTH + 1) }],
    ["negative size", { ...selected, rect: { x: 0, y: 0, width: -1, height: 1 } }],
    ["missing rect", { ...selected, rect: undefined }],
  ])("rejects %s", (_label, data) => {
    expect(read(data)).toBeNull();
  });
});

describe("element info messages", () => {
  const base = { channel: "virta", v: PROTOCOL_VERSION, frameId: "f1" };
  const info = {
    vid: "a1b2c3d4",
    tag: "a",
    attributes: [{ name: "href", value: "/pricing" }],
    text: "Buy",
    textOnly: true,
    styles: { color: "rgb(0, 0, 0)", "--brand": "#5b3df5" },
    rect: { x: 0, y: 0, width: 40, height: 20 },
    parent: { tag: "div", display: "flex", flexDirection: "row" },
  };
  const answer = { ...base, type: "elementInfo", seq: 3, info };
  const read = (data: unknown) => readFrameMessage({ source: frame, data }, filter);
  const long = "x".repeat(MAX_INSPECTED_LENGTH + 1);

  it("accepts an element, one at the top of the document, and a missing one", () => {
    expect(read(answer)).toEqual(answer);
    expect(read({ ...answer, info: { ...info, parent: null } })).not.toBeNull();
    expect(read({ ...answer, info: null })).not.toBeNull();
  });

  it.each([
    ["missing seq", { ...answer, seq: undefined }],
    ["long text", { ...answer, info: { ...info, text: long } }],
    ["long style value", { ...answer, info: { ...info, styles: { color: long } } }],
    [
      "too many styles",
      {
        ...answer,
        info: {
          ...info,
          styles: Object.fromEntries(
            Array.from({ length: MAX_INSPECTED_PROPERTIES + 1 }, (_, i) => [`--p${i}`, "1"]),
          ),
        },
      },
    ],
    [
      "too many attributes",
      {
        ...answer,
        info: {
          ...info,
          attributes: Array.from({ length: MAX_INSPECTED_ATTRIBUTES + 1 }, (_, i) => ({
            name: `data-a${i}`,
            value: "",
          })),
        },
      },
    ],
    ["empty tag", { ...answer, info: { ...info, tag: "" } }],
  ])("rejects %s", (_label, data) => {
    expect(read(data)).toBeNull();
  });
});

describe("snapshot messages", () => {
  const base = { channel: "virta", v: PROTOCOL_VERSION, frameId: "f1" };
  const repairs = [{ actionIndex: 2, proposedVid: "a1b2c3d4" }];
  const ready = { ...base, type: "snapshotReady", size: { width: 400, height: 900 }, repairs };
  const failed = { ...base, type: "snapshotError", actionIndex: 3, reason: "target not found: x" };
  const read = (data: unknown) => readFrameMessage({ source: frame, data }, filter);

  it("accepts a finished replay and a failed one", () => {
    expect(read(ready)).toEqual(ready);
    expect(read({ ...failed, repairs })).toEqual({ ...failed, repairs });
    expect(read({ ...failed, actionIndex: null, repairs: [] })).not.toBeNull();
  });

  it.each([
    ["negative size", { ...ready, size: { width: -1, height: 0 } }],
    ["fractional index", { ...failed, actionIndex: 1.5, repairs: [] }],
    ["long reason", { ...failed, reason: "r".repeat(MAX_SNAPSHOT_REASON_LENGTH + 1), repairs: [] }],
    ["empty vid", { ...ready, repairs: [{ actionIndex: 0, proposedVid: "" }] }],
    ["too many repairs", { ...ready, repairs: Array(MAX_SNAPSHOT_REPAIRS + 1).fill(repairs[0]) }],
    ["missing repairs", { ...failed }],
  ])("rejects %s", (_label, data) => {
    expect(read(data)).toBeNull();
  });
});

describe("recorded actions", () => {
  const target = { vid: "a1b2c3d4" };
  const ok = (action: unknown) => RecordedAction.safeParse(action).success;

  it("takes what the recorder makes", () => {
    expect(ok({ t: "click", target, count: 2 })).toBe(true);
    expect(ok({ t: "click", target: { fallback: { css: "#x" } }, button: "right" })).toBe(true);
    expect(
      ok({ t: "type", target, text: "x".repeat(MAX_RECORDED_TEXT_LENGTH), replace: true }),
    ).toBe(true);
    expect(ok({ t: "press", key: "Escape" })).toBe(true);
    expect(ok({ t: "scroll", x: 0, y: 400 })).toBe(true);
    expect(ok({ t: "focus", target })).toBe(true);
  });

  it("refuses other kinds, extra fields and anything over the limits", () => {
    expect(ok({ t: "eval", code: "alert(1)" })).toBe(false);
    expect(ok({ t: "swipe", target })).toBe(false);
    expect(ok({ t: "click", target, extra: "x".repeat(1_000_000) })).toBe(false);
    expect(ok({ t: "click", target: { ...target, extra: 1 } })).toBe(false);
    expect(
      ok({ t: "type", target, text: "x".repeat(MAX_RECORDED_TEXT_LENGTH + 1), replace: true }),
    ).toBe(false);
    expect(ok({ t: "type", target, text: "x" })).toBe(false);
    const values = Array.from({ length: MAX_RECORDED_VALUES + 1 }, () => "v");
    expect(ok({ t: "select", target, values })).toBe(false);
    expect(ok({ t: "press", key: "k".repeat(MAX_RECORDED_KEY_LENGTH + 1) })).toBe(false);
    const css = "a".repeat(MAX_RECORDED_SELECTOR_LENGTH + 1);
    expect(ok({ t: "click", target: { fallback: { css } } })).toBe(false);
    expect(ok({ t: "click", target: { fallback: { name: "Save" } } })).toBe(false);
    expect(ok({ t: "scroll", x: Number.POSITIVE_INFINITY, y: 0 })).toBe(false);
  });
});

describe("utf8Length", () => {
  it("matches the encoded length", () => {
    for (const text of [
      "",
      "abc",
      "é",
      "字字",
      "😀",
      JSON.stringify({ t: "type", text: "a字😀\n" }),
    ]) {
      expect(utf8Length(text)).toBe(new TextEncoder().encode(text).length);
    }
  });
});

describe("flow:elements", () => {
  const visual = {
    vid: "image001",
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    opacity: 1,
    css: "",
    text: "",
  };
  const read = (elements: unknown[]) =>
    readFrameMessage(
      {
        source: frame,
        data: {
          channel: "virta",
          v: PROTOCOL_VERSION,
          frameId: "f1",
          type: "flow:elements",
          seq: 1,
          elements,
        },
      },
      filter,
    );

  it("accepts only PNG and WebP base64 URLs and known element fields", () => {
    for (const image of ["data:image/png;base64,QQ==", "data:image/webp;base64,+/8="])
      expect(read([{ ...visual, image }])).not.toBeNull();
    for (const image of [
      "https://example.org/a.png",
      "data:image/svg+xml;base64,QQ==",
      "data:image/png,QQ==",
      "data:image/png;base64,",
      "data:image/webp;base64,Q!Q=",
    ])
      expect(read([{ ...visual, image }])).toBeNull();
    expect(read([{ ...visual, html: "<div>" }])).toBeNull();
  });

  it("bounds individual images, total image length and element count", () => {
    const image = "data:image/webp;base64,".padEnd(128000, "A");
    const full = Array.from({ length: 4 }, () => ({ ...visual, image }));
    expect(read(full)).not.toBeNull();
    expect(read([{ ...visual, image: image + "A" }])).toBeNull();
    expect(read([...full, { ...visual, image: "data:image/png;base64,QQ==" }])).toBeNull();
    expect(read(Array.from({ length: 400 }, () => visual))).not.toBeNull();
    expect(read(Array.from({ length: 401 }, () => visual))).toBeNull();
  });
});
