import { IconSet } from "@virta/schema";
import type { AssetResolver } from "./assets";

/** Resolve name collisions identically on every peer, including after concurrent set renames. */
export function iconReferences(sets: readonly IconSet[]): Record<string, string> {
  const entries = new Map<string, string>();
  for (const set of [...sets].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const parsed = IconSet.safeParse(set);
    if (!parsed.success || set.name.includes("/")) continue;
    for (const [name, id] of Object.entries(parsed.data.icons).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const key = `${set.name}/${name}`;
      if (!name.includes("/") && !entries.has(key)) entries.set(key, id);
    }
  }
  return Object.fromEntries(entries);
}

export function iconManifest(refs: Readonly<Record<string, string>>, resolve: AssetResolver) {
  return Object.fromEntries(
    Object.entries(refs).flatMap(([name, id]) => {
      const url = resolve({ kind: "id", id });
      return url ? [[name, url]] : [];
    }),
  );
}
