/** A PNG data URL with a valid header of the given size (the pixel data is not checked). */
export function pngHeader(width: number, height: number, seed = 0): string {
  const u32 = (value: number) => [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ];
  const bytes = [
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...u32(13),
    ...[0x49, 0x48, 0x44, 0x52],
    ...u32(width),
    ...u32(height),
    ...[8, 6, 0, 0, 0],
    ...u32(seed),
    0,
  ];
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
}
