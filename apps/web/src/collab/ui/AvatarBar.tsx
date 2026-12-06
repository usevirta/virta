import { useState, type CSSProperties, type ReactElement } from "react";
import { initialsOf } from "../../app/layout/initials";
import { useT } from "../../i18n/hooks";
import { Avatar, AvatarStack, Button, Icon, Popover, Tooltip } from "../../ui";
import { actorLabel } from "./peer-style";
import type { FollowApi } from "../follow";
import type { PeerPresence, PresenceActor } from "../presence";
import "./presence.css";

/** Avatars shown before the rest collapse into "+N". */
export const MAX_AVATARS = 4;

type Props = {
  /** The other clients in the project (collab/presence). */
  peers: readonly PeerPresence[];
  /** The signed-in user, shown last; null without one. */
  self: PresenceActor | null;
  max?: number;
  /**
   * Follow and spotlight (collab/follow): each avatar opens a card to follow that actor, or, on
   * this user, to start a spotlight. Without it the avatars are not interactive.
   */
  follow?: Pick<FollowApi, "following" | "spotlighting" | "follow" | "stop" | "spotlight">;
};

const keyOf = (actor: PresenceActor) => `${actor.kind}:${actor.id}`;

/**
 * One entry per actor, with its first client: the same person in two tabs is one avatar, and
 * never this user.
 */
function actorsOf(peers: readonly PeerPresence[], self: PresenceActor | null): PeerPresence[] {
  const seen = new Set<string>(self ? [keyOf(self)] : []);
  const actors: PeerPresence[] = [];
  for (const peer of peers) {
    const key = keyOf(peer.actor);
    if (seen.has(key)) continue;
    seen.add(key);
    actors.push(peer);
  }
  return actors;
}

const MORE_STYLE = { "--av": "var(--muted)" } as CSSProperties;

/**
 * Presence in the top bar and in the Focus people pill (10 · Multiplayer): the actors in the
 * project, agents as hexagons with their label, then this user. Past `max` the rest collapse
 * into "+N", whose tooltip names them.
 */
export function AvatarBar({ peers, self, max = MAX_AVATARS, follow }: Props) {
  const t = useT("common");
  // The avatar whose card is open: the client to follow, or null for this user.
  const [card, setCard] = useState<{ anchor: Element; peer: PeerPresence | null } | null>(null);
  const actors = actorsOf(peers, self);
  if (actors.length === 0 && self === null) return null;
  const visible = actors.length > max ? actors.slice(0, Math.max(0, max - 1)) : actors;
  const hidden = actors.slice(visible.length);
  const followedKey = follow?.following ? keyOf(follow.following.actor) : null;

  // With follow, an avatar is a button that opens its card.
  const interactive = (avatar: ReactElement, peer: PeerPresence | null) =>
    follow ? (
      <button
        type="button"
        className="pr-avatars__btn"
        aria-haspopup="dialog"
        onClick={(event) => {
          setCard({ anchor: event.currentTarget, peer });
        }}
      >
        {avatar}
      </button>
    ) : (
      avatar
    );

  const cardActor = card ? (card.peer?.actor ?? self) : null;
  const cardFollowed = card?.peer ? follow?.following?.clientId === card.peer.clientId : false;
  return (
    <AvatarStack aria-label={t("presence.people")} className="pr-avatars">
      {visible.map((peer) => {
        const { actor } = peer;
        return (
          <Tooltip key={keyOf(actor)} content={actor.name} placement="bottom">
            {interactive(
              <Avatar
                name={actor.name}
                initials={initialsOf(actor.name, "")}
                color={actor.color === "agent" ? undefined : actor.color}
                agent={actor.kind === "agent"}
                following={followedKey === keyOf(actor)}
              />,
              peer,
            )}
          </Tooltip>
        );
      })}
      {hidden.length > 0 ? (
        <Tooltip content={hidden.map(({ actor }) => actor.name).join(", ")} placement="bottom">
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
          {interactive(
            <Avatar
              name={t("presence.you", { name: self.name })}
              initials={initialsOf(self.name, "")}
              color="me"
              className="pr-avatars__me"
            />,
            null,
          )}
        </Tooltip>
      ) : null}
      {follow && card && cardActor ? (
        <Popover
          open
          onOpenChange={(open) => {
            if (!open) setCard(null);
          }}
          anchor={card.anchor}
          placement="bottom-end"
          aria-label={cardActor.name}
          pad
          className="pr-card"
        >
          <div className="pr-card__who">
            <Avatar
              name={cardActor.name}
              initials={initialsOf(cardActor.name, "")}
              color={card.peer ? (cardActor.color === "agent" ? undefined : cardActor.color) : "me"}
              agent={cardActor.kind === "agent"}
              size="lg"
              aria-hidden="true"
              role="presentation"
            />
            <span className="pr-card__name">
              {card.peer ? cardActor.name : t("presence.you", { name: cardActor.name })}
            </span>
          </div>
          {card.peer ? (
            <Button
              size="sm"
              block
              onClick={() => {
                const { peer } = card;
                setCard(null);
                if (cardFollowed) follow.stop();
                else if (peer) follow.follow(peer);
              }}
            >
              <Icon name="cursor" />
              {cardFollowed
                ? t("follow.stopFollowing")
                : t("follow.follow", { name: actorLabel(cardActor) })}
            </Button>
          ) : (
            <Button
              size="sm"
              block
              onClick={() => {
                setCard(null);
                follow.spotlight(!follow.spotlighting);
              }}
            >
              <Icon name={follow.spotlighting ? "stop" : "spotlight"} />
              {follow.spotlighting ? t("follow.stopSpotlight") : t("follow.spotlightMe")}
            </Button>
          )}
        </Popover>
      ) : null}
    </AvatarStack>
  );
}
