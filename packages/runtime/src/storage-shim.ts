/**
 * In-memory replacements for `localStorage` and `sessionStorage`. Frames have an opaque origin,
 * where the native getters throw a SecurityError; the shim gives each frame document its own
 * empty storage that disappears on reload (03 · Rendering).
 *
 * The objects follow the Web Storage semantics pages rely on: string coercion of keys and values,
 * insertion-ordered `key(n)`, `length`, named property access (`storage.foo`, `delete
 * storage.foo`, `Object.keys(storage)`) and `instanceof Storage`. There is no quota and no
 * `storage` event, which only fires in other documents of the same origin.
 */

function requireArgs(args: readonly unknown[], count: number, method: string): void {
  if (args.length < count) {
    throw new TypeError(
      `Failed to execute '${method}' on 'Storage': ${count} argument${count > 1 ? "s" : ""} required, but only ${args.length} present.`,
    );
  }
}

/** Creates an empty storage. `storagePrototype` is the native `Storage.prototype`, when present. */
export function createMemoryStorage(storagePrototype?: object): Storage {
  const items = new Map<string, string>();

  const methods = Object.create(storagePrototype ?? Object.prototype, {
    length: { get: () => items.size, enumerable: true, configurable: true },
    key: {
      value: (...args: unknown[]) => {
        requireArgs(args, 1, "key");
        // WebIDL `unsigned long` conversion.
        const index = Number(args[0]) >>> 0;
        if (index >= items.size) {
          return null;
        }
        let i = 0;
        for (const key of items.keys()) {
          if (i++ === index) {
            return key;
          }
        }
        return null;
      },
    },
    getItem: {
      value: (...args: unknown[]) => {
        requireArgs(args, 1, "getItem");
        return items.get(String(args[0])) ?? null;
      },
    },
    setItem: {
      value: (...args: unknown[]) => {
        requireArgs(args, 2, "setItem");
        items.set(String(args[0]), String(args[1]));
      },
    },
    removeItem: {
      value: (...args: unknown[]) => {
        requireArgs(args, 1, "removeItem");
        items.delete(String(args[0]));
      },
    },
    clear: { value: () => items.clear() },
  }) as object;
  const target = Object.create(methods) as object;

  // Stored keys show up as own properties unless the prototype chain has a property of that
  // name, mirroring the named property visibility of the native object.
  const isNamedItem = (prop: string | symbol): prop is string =>
    typeof prop === "string" && items.has(prop) && !(prop in methods);

  return new Proxy(target, {
    get(obj, prop) {
      return isNamedItem(prop) ? items.get(prop) : (Reflect.get(obj, prop) as unknown);
    },
    set(obj, prop, value) {
      if (typeof prop === "symbol") {
        return Reflect.set(obj, prop, value);
      }
      items.set(prop, String(value));
      return true;
    },
    defineProperty(obj, prop, descriptor) {
      if (typeof prop === "symbol") {
        return Reflect.defineProperty(obj, prop, descriptor);
      }
      items.set(prop, String(descriptor.value));
      return true;
    },
    deleteProperty(obj, prop) {
      if (typeof prop === "string" && items.has(prop)) {
        items.delete(prop);
        return true;
      }
      return Reflect.deleteProperty(obj, prop);
    },
    has(obj, prop) {
      return isNamedItem(prop) || Reflect.has(obj, prop);
    },
    ownKeys() {
      return [...items.keys()];
    },
    getOwnPropertyDescriptor(_obj, prop) {
      return isNamedItem(prop)
        ? { value: items.get(prop), writable: true, enumerable: true, configurable: true }
        : undefined;
    },
  }) as Storage;
}

/** Replaces `localStorage` and `sessionStorage` of `win` with separate in-memory storages. */
export function installStorageShim(win: Window): void {
  const native = (win as Window & typeof globalThis).Storage as { prototype: object } | undefined;
  for (const name of ["localStorage", "sessionStorage"] as const) {
    const storage = createMemoryStorage(native?.prototype);
    Object.defineProperty(win, name, {
      get: () => storage,
      enumerable: true,
      configurable: true,
    });
  }
}
