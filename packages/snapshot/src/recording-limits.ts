/** Actions one recording may stream; the recorder stops sending further ones. */
export const MAX_RECORDED_ACTIONS = 1000;
/** Serialized size (UTF-8 bytes of the JSON) all actions of one recording may take together. */
export const MAX_RECORDING_BYTES = 256 * 1024;

/** UTF-8 length of a well-formed string (e.g. `JSON.stringify` output), without encoding it. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      // A surrogate pair: one code point of four bytes.
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}
/** Longest text a recorded `type` or `setValue` carries, and longest selected value. */
export const MAX_RECORDED_TEXT_LENGTH = 10_000;
/** Most values a recorded `select` carries. */
export const MAX_RECORDED_VALUES = 100;
/** Longest key name of a recorded `press` (`AudioVolumeMute` and the like fit). */
export const MAX_RECORDED_KEY_LENGTH = 32;
/** Longest CSS selector fallback of a recorded target; a longer one is left out. */
export const MAX_RECORDED_SELECTOR_LENGTH = 1000;
/** Longest role, accessible name or text fallback of a recorded target. */
export const MAX_RECORDED_FALLBACK_LENGTH = 200;
