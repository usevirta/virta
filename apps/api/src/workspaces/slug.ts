import { randomInt } from "node:crypto";
import { z } from "zod";

export const SLUG_MAX_LENGTH = 48;
const FALLBACK_SLUG = "workspace";
const SUFFIX_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** Lowercase letters and digits separated by single hyphens. */
export const SlugSchema = z
  .string()
  .min(1)
  .max(SLUG_MAX_LENGTH)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, digits and single hyphens");

/** URL-safe slug from a display name: accents folded, everything else collapsed to hyphens. */
export function slugify(name: string, fallback: string = FALLBACK_SLUG): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH - 7)
    .replace(/-+$/g, "");
  return slug || fallback;
}

/** `base-xxxxxx`, used to resolve slug collisions. */
export function withRandomSuffix(base: string): string {
  let suffix = "";
  for (let i = 0; i < 6; i++) suffix += SUFFIX_ALPHABET[randomInt(SUFFIX_ALPHABET.length)];
  return `${base}-${suffix}`;
}
