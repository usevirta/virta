import { SVG_MIME } from "./mime";

/** How many leading bytes of an upload are read first to detect its type. */
export const SNIFF_BYTES = 4096;

/**
 * Most leading bytes read to find the document element of a text upload (a long license comment
 * may come first). Past it the type is refused rather than guessed.
 */
export const SNIFF_MAX_BYTES = 256 * 1024;

/** Text types that have no signature: the declared one is kept when the bytes are plain text. */
export const TEXT_MIMES = ["application/json", "text/javascript", "text/css"];

const MP4_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "dash",
  "M4V ",
  "mmp4",
  "MSNV",
]);
const AVIF_BRANDS = new Set(["avif", "avis"]);

const ascii = (bytes: Uint8Array, start: number, end: number) =>
  Buffer.from(bytes.subarray(start, end)).toString("latin1");

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0) =>
  signature.every((byte, i) => bytes[offset + i] === byte);

/** ISO BMFF (`ftyp` box) brands: the major brand and the compatible ones. */
function isoBrands(bytes: Buffer): string[] | undefined {
  if (bytes.length < 12 || ascii(bytes, 4, 8) !== "ftyp") return undefined;
  const boxSize = Math.min(bytes.readUInt32BE(0), bytes.length);
  const brands = [ascii(bytes, 8, 12)];
  for (let i = 16; i + 4 <= boxSize; i += 4) brands.push(ascii(bytes, i, i + 4));
  return brands;
}

/** Most tables a real font has; larger counts mean the bytes are not a font header. */
const MAX_FONT_TABLES = 512;

/**
 * Whether the bytes start with a plausible sfnt header (TrueType, OpenType): a table count, the
 * binary search fields derived from it, and a first table record with a printable tag.
 */
function isSfntHeader(bytes: Buffer): boolean {
  if (bytes.length < 28) return false;
  const numTables = bytes.readUInt16BE(4);
  if (numTables < 1 || numTables > MAX_FONT_TABLES) return false;
  const entrySelector = Math.floor(Math.log2(numTables));
  const searchRange = 2 ** entrySelector * 16;
  if (
    bytes.readUInt16BE(6) !== searchRange ||
    bytes.readUInt16BE(8) !== entrySelector ||
    bytes.readUInt16BE(10) !== numTables * 16 - searchRange
  ) {
    return false;
  }
  return /^[\x20-\x7e]{4}$/.test(ascii(bytes, 12, 16));
}

/** Whether the bytes start with a plausible WOFF or WOFF2 header for a file of `size` bytes. */
function isWoffHeader(bytes: Buffer, size: number): boolean {
  if (bytes.length < 14) return false;
  const numTables = bytes.readUInt16BE(12);
  return (
    bytes.readUInt32BE(8) === size &&
    numTables >= 1 &&
    numTables <= MAX_FONT_TABLES &&
    (bytes.length < 16 || bytes.readUInt16BE(14) === 0)
  );
}

function binaryType(bytes: Buffer, size: number): string | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  const head6 = ascii(bytes, 0, 6);
  if (head6 === "GIF87a" || head6 === "GIF89a") return "image/gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  const brands = isoBrands(bytes);
  if (brands?.some((brand) => AVIF_BRANDS.has(brand))) return "image/avif";
  if (brands?.some((brand) => MP4_BRANDS.has(brand))) return "video/mp4";
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3]) && ascii(bytes, 0, 64).includes("webm")) {
    return "video/webm";
  }
  const head4 = ascii(bytes, 0, 4);
  if (head4 === "wOF2" && isWoffHeader(bytes, size)) return "font/woff2";
  if (head4 === "wOFF" && isWoffHeader(bytes, size)) return "font/woff";
  if (head4 === "OTTO" && isSfntHeader(bytes)) return "font/otf";
  if ((head4 === "true" || startsWith(bytes, [0x00, 0x01, 0x00, 0x00])) && isSfntHeader(bytes)) {
    return "font/ttf";
  }
  if (ascii(bytes, 0, 5) === "%PDF-") return "application/pdf";
  return undefined;
}

/** The sample as text, or undefined when it is not UTF-8 or holds control bytes. */
function asText(bytes: Buffer): string | undefined {
  try {
    // `stream` tolerates a multi-byte character cut off at the end of the sample.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
    // eslint-disable-next-line no-control-regex -- binary detection
    return /[\u0000-\u0008\u000e-\u001f]/.test(text) ? undefined : text;
  } catch {
    return undefined;
  }
}

export type RootVerdict = "svg" | "other" | "undetermined";

/**
 * What the document element of a text is, after the prolog (XML declaration, processing
 * instructions, comments, doctype). `undetermined` when the text ends inside the prolog or before
 * the element name: more bytes are needed.
 */
export function documentRoot(text: string): RootVerdict {
  let rest = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (;;) {
    rest = rest.trimStart();
    const prolog = /^(<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>)/i.exec(
      rest,
    );
    if (!prolog) break;
    rest = rest.slice(prolog[0].length);
  }
  if (/^<svg[\s/>]/i.test(rest)) return "svg";
  // An unterminated prolog item, or too little text to tell `<svg ` from another element.
  if (rest === "" || /^<[?!]/.test(rest) || "<svg".startsWith(rest.toLowerCase())) {
    return "undetermined";
  }
  return "other";
}

/** Whether the document element is `<svg>` (see `documentRoot`). */
export function isSvgText(text: string): boolean {
  return documentRoot(text) === "svg";
}

export type SniffResult =
  /** The detected type; for plain text without a signature, the declared text type. */
  | { mime: string }
  /** No allowed type matches the bytes. */
  | { mime: undefined }
  /** The sample ends before the type is known: read more of the file. */
  | { incomplete: true };

/**
 * The media type of an upload of `size` bytes, detected from its first bytes instead of trusting
 * the client: binary formats by their header, SVG by its document element. Plain text whose
 * document element is not `<svg>` keeps the declared type when that is a text type; text that
 * could still be SVG never does (`incomplete` asks for more bytes).
 */
export function sniffMime(sample: Buffer, declared: string, size: number): SniffResult {
  const binary = binaryType(sample, size);
  if (binary) return { mime: binary };
  const text = asText(sample);
  if (text === undefined) return { mime: undefined };
  const root = documentRoot(text);
  if (root === "svg") return { mime: SVG_MIME };
  if (root === "undetermined" && sample.length < size) return { incomplete: true };
  if (root === "undetermined" && text.trimStart().startsWith("<")) return { mime: undefined };
  return { mime: TEXT_MIMES.includes(declared) ? declared : undefined };
}
