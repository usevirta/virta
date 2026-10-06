import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useT } from "../i18n/hooks";
import {
  formatShortcut,
  listShortcuts,
  registerShortcut,
  subscribeShortcuts,
  type KeyNames,
  type Shortcut,
  type ShortcutInfo,
} from "./registry";

/**
 * Registers shortcuts while the component is mounted. The handlers and `when` checks are read
 * from the latest render, so they may close over fresh state without re-registering; the binding
 * itself changes only when its metadata does.
 */
export function useShortcuts(shortcuts: readonly Shortcut[]): void {
  const latest = useRef(shortcuts);
  useLayoutEffect(() => {
    latest.current = shortcuts;
  });
  const signature = shortcuts
    .map(
      (s) =>
        `${s.id}|${s.combo}|${s.group}|${s.labelKey}|${s.scope ?? ""}|${String(s.allowInInput)}|${s.order ?? ""}`,
    )
    .join("\n");
  useEffect(() => {
    const removers = latest.current.map((spec, index) =>
      registerShortcut({
        ...spec,
        run: (event) => {
          latest.current[index]?.run(event);
        },
        when: () => latest.current[index]?.when?.() ?? true,
      }),
    );
    return () => {
      for (const remove of removers) remove();
    };
  }, [signature]);
}

export function useShortcut(shortcut: Shortcut): void {
  useShortcuts([shortcut]);
}

/** Every registered shortcut, kept current while features mount and unmount. */
export function useRegisteredShortcuts(): readonly ShortcutInfo[] {
  return useSyncExternalStore(subscribeShortcuts, listShortcuts);
}

/** Formats a combo for the platform, with the key names translated to the active locale. */
export function useShortcutFormat(): (combo: string) => string {
  const t = useT("common");
  const names: KeyNames = {
    shift: t("shortcuts.keys.shift"),
    alt: t("shortcuts.keys.alt"),
    mod: t("shortcuts.keys.ctrl"),
    escape: t("shortcuts.keys.escape"),
    enter: t("shortcuts.keys.enter"),
    delete: t("shortcuts.keys.delete"),
    backspace: t("shortcuts.keys.backspace"),
    space: t("shortcuts.keys.space"),
  };
  const key = Object.values(names).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures every translated name
  return useCallback((combo: string) => formatShortcut(combo, undefined, names), [key]);
}
