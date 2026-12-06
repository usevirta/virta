import { initialsOf } from "../../app/layout/initials";
import { useT } from "../../i18n/hooks";
import { Avatar, AvatarStack, Tooltip } from "../../ui";
import type { PeerPresence, PresenceActor } from "../presence";
import type { CSSProperties } from "react";
import "./presence.css";

/** Avatars shown before the rest collapse into "+N". */
export const MAX_AVATARS = 4;

type Props = {
  /** The other clients in the project (collab/presence). */
  peers: readonly PeerPresence[];
  /** The signed-in user, shown last; null without one. */
  self: PresenceActor | null;
  max?: number;
};

/** One entry per actor: the same person in two tabs is one avatar, and never this user. */
function actorsOf(peers: readonly PeerPresence[], self: PresenceActor | null): PresenceActor[] {
  const seen = new Set<string>(self ? [`${self.kind}:${self.id}`] : []);
  const actors: PresenceActor[] = [];
  for (const { actor } of peers) {
    const key = `${actor.kind}:${actor.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    actors.push(actor);
  }
  return actors;
}

const MORE_STYLE = { "--av": "var(--muted)" } as CSSProperties;

/**
 * Presence in the top bar and in the Focus people pill (10 · Multiplayer): the actors in the
 * project, agents as hexagons with their label, then this user. Past `max` the rest collapse
 * into "+N", whose tooltip names them.
 */
export function AvatarBar({ peers, self, max = MAX_AVATARS }: Props) {
  const t = useT("common");
  const actors = actorsOf(peers, self);
  if (actors.length === 0 && self === null) return null;
  const visible = actors.length > max ? actors.slice(0, Math.max(0, max - 1)) : actors;
  const hidden = actors.slice(visible.length);
  return (
    <AvatarStack aria-label={t("presence.people")} className="pr-avatars">
      {visible.map((actor) => (
        <Tooltip key={`${actor.kind}:${actor.id}`} content={actor.name} placement="bottom">
          <Avatar
            name={actor.name}
            initials={initialsOf(actor.name, "")}
            color={actor.color === "agent" ? undefined : actor.color}
            agent={actor.kind === "agent"}
          />
        </Tooltip>
      ))}
      {hidden.length > 0 ? (
        <Tooltip content={hidden.map((actor) => actor.name).join(", ")} placement="bottom">
          <Avatar
            name={t("presence.more", { count: hidden.length })}
            initials={`+${hidden.length}`}
            className="pr-avatars__more"
            style={MORE_STYLE}
          />
        </Tooltip>
      ) : null}
      {self ? (
        <Tooltip content={t("presence.you", { name: self.name })} placement="bottom">
          <Avatar
            name={t("presence.you", { name: self.name })}
            initials={initialsOf(self.name, "")}
            color="me"
            className="pr-avatars__me"
          />
        </Tooltip>
      ) : null}
    </AvatarStack>
  );
}
