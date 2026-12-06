/*
 * DTCG (Design Tokens Community Group) JSON as Virta reads and writes it.
 *
 * Structure: nested groups (objects) whose leaves are tokens with `$value`, `$type`,
 * `$description` and `$extensions`. A variable `color/brand/primary` is the token at
 * `color.brand.primary`; an alias is the string `{color.brand.primary}`.
 *
 * Modes (DTCG has no standard for them): one file holds the whole token set, and every
 * collection is a top-level group marked with `$extensions["com.virta.collection"]`:
 * `{ name, modes: string[], defaultMode: string }`. A token's `$value` is its value in the
 * default mode, and its other modes are in `$extensions["com.virta.modes"]`, an object keyed
 * by mode name whose entries use the same encoding as `$value`. Tools that ignore the
 * extensions see the default mode only. Per-variable settings that DTCG cannot express
 * (scopes, css name, publishing flag, a name that is not a valid DTCG key) are in
 * `$extensions["com.virta"]`.
 *
 * Importing also accepts the usual "one file per mode" convention: several files without
 * collection markers, each one a mode named after its file (`light.json`, `dark.json`).
 *
 * Types written: `color` (CSS color string), `dimension` (`"16px"`), `number`, `fontFamily`,
 * `fontWeight`, plus the non-standard `string` and `boolean` that most tools tolerate.
 */

export const EXT_COLLECTION = "com.virta.collection";
export const EXT_MODES = "com.virta.modes";
export const EXT_VARIABLE = "com.virta";

/** Characters a DTCG name cannot hold; replaced by `_` on export. */
export function dtcgKey(segment: string): string {
  const key = segment.trim().replace(/[.{}]/g, "_");
  if (key.length === 0) return "_";
  return key.startsWith("$") ? `_${key.slice(1)}` : key;
}

/** The alias syntax: the whole string is `{path.to.token}`. */
export function aliasPath(value: string): string[] | undefined {
  const match = /^\{([^{}]+)\}$/.exec(value);
  return match ? match[1]!.split(".") : undefined;
}
