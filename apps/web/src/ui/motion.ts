import { useSyncExternalStore } from "react";

/** Motion tokens as CSS values, for inline styles. The numbers live in tokens.css. */
export const MOTION = {
  duration: {
    fast: "var(--dur-fast)",
    base: "var(--dur)",
    pop: "var(--dur-pop)",
  },
  easing: {
    spring: "var(--ease)",
    pop: "var(--ease-pop)",
    out: "var(--ease-out)",
  },
} as const;

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia(REDUCED_MOTION_QUERY).matches;
}

function subscribe(onChange: () => void): () => void {
  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
}

/** True while the user asks for reduced motion; follows the setting live. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, prefersReducedMotion, () => false);
}

/** Reads a duration token (for example "--dur-pop") in milliseconds, 0 when motion is reduced. */
export function durationMs(token: "--dur-fast" | "--dur" | "--dur-pop"): number {
  if (prefersReducedMotion()) return 0;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return raw.endsWith("ms") ? Number.parseFloat(raw) : Number.parseFloat(raw) * 1000;
}
