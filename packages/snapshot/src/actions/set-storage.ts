import type { ActionOptions } from "../events";

export type StorageArea = ActionOptions<"setStorage">["area"];

/**
 * Where `setStorage` writes, per area. Left out, an area is the window's `localStorage` or
 * `sessionStorage`, which in a frame is the in-memory storage the runtime installs.
 */
export type StorageAreas = Partial<Record<StorageArea, Pick<Storage, "setItem" | "removeItem">>>;

/** Writes a key of the page storage, or removes it when the value is null. */
export function setStorage(
  doc: Document,
  { area, key, value }: ActionOptions<"setStorage">,
  storage: StorageAreas = {},
): void {
  const target = storage[area] ?? windowStorage(doc, area);
  if (value === null) target.removeItem(key);
  else target.setItem(key, value);
}

function windowStorage(doc: Document, area: StorageArea): Storage {
  try {
    const storage = doc.defaultView?.[area === "local" ? "localStorage" : "sessionStorage"];
    if (storage) return storage;
  } catch {
    // Opaque origins without the runtime shim throw a SecurityError.
  }
  throw new Error(`setStorage: ${area}Storage is not available`);
}
