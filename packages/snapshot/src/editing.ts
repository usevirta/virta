import type { Action } from "@virta/schema";
export * from "./recording";
export * from "./quick-states";
export * from "./repair-actions";

export function recordedActions(base: readonly Action[], take: readonly Action[] = []) {
  return [...base, ...take];
}
