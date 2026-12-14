import { useSyncExternalStore } from "react";

/** Narrow screens and short, touch-first screens in landscape. */
export const SMALL_SCREEN_QUERY = "(max-width: 699px), (pointer: coarse) and (max-height: 499px)";

function smallScreen(): boolean {
  return typeof matchMedia === "function" && matchMedia(SMALL_SCREEN_QUERY).matches;
}

function subscribe(onChange: () => void): () => void {
  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia(SMALL_SCREEN_QUERY);
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
}

/** Follows changes to screen size, orientation and primary pointer. */
export function useSmallScreen(): boolean {
  return useSyncExternalStore(subscribe, smallScreen, () => false);
}
