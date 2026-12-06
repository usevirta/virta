import type { PresenceActor } from "@virta/schema";
import type { CSSProperties } from "react";

/**
 * The actor's color and the ink on it, as the `--c` / `--c-ink` pair the presence chrome reads.
 * Agents always wear `--agent`; people their stable collaborator color (16 · Color).
 */
export function actorColorVars(actor: PresenceActor): CSSProperties {
  return actor.kind === "agent"
    ? ({ "--c": "var(--agent)", "--c-ink": "var(--agent-ink)" } as CSSProperties)
    : ({ "--c": `var(--${actor.color})`, "--c-ink": "var(--on-solid)" } as CSSProperties);
}

/** The name shown on cursors and selection tags: the first name of people, the full agent label. */
export function actorLabel(actor: PresenceActor): string {
  if (actor.kind === "agent") return actor.name;
  return actor.name.split(/\s+/)[0] ?? actor.name;
}
