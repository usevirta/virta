/** Minimal image headers, enough for `thumbnailSize`: the pixel data itself is not checked. */

const text = (value: string) => [...value].map((char) => char.charCodeAt(0));
const u16le = (value: number) => [value & 0xff, (value >>> 8) & 0xff];
const u24le = (value: number) => [...u16le(value), (value >>> 16) & 0xff];
const u32le = (value: number) => [...u16le(value), ...u16le(value >>> 16)];
const u32be = (value: number) => u32le(value).reverse();

const dataUrl = (type: "png" | "webp", bytes: number[]) =>
  `data:image/${type};base64,${btoa(String.fromCharCode(...bytes))}`;

export const pngHeader = (width: number, height: number) =>
  dataUrl("png", [
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...u32be(13),
    ...text("IHDR"),
    ...u32be(width),
    ...u32be(height),
    ...[8, 6, 0, 0, 0, 0, 0, 0, 0],
  ]);

const riff = (chunk: number[]) => [
  ...text("RIFF"),
  ...u32le(chunk.length + 4),
  ...text("WEBP"),
  ...chunk,
];

export const webpLossyHeader = (width: number, height: number) =>
  dataUrl(
    "webp",
    riff([
      ...text("VP8 "),
      ...u32le(10),
      0,
      0,
      0,
      0x9d,
      0x01,
      0x2a,
      ...u16le(width),
      ...u16le(height),
    ]),
  );

export const webpLosslessHeader = (width: number, height: number) =>
  dataUrl(
    "webp",
    riff([
      ...text("VP8L"),
      ...u32le(5),
      0x2f,
      ...u32le((width - 1) | ((height - 1) << 14)),
      0,
      0,
      0,
    ]),
  );

export const webpExtendedHeader = (width: number, height: number) =>
  dataUrl(
    "webp",
    riff([...text("VP8X"), ...u32le(10), 0x10, 0, 0, 0, ...u24le(width - 1), ...u24le(height - 1)]),
  );
