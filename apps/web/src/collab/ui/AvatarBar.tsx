import { useRef, useState, type CSSProperties, type ReactElement } from "react";
import { z } from "zod";
import { initialsOf } from "../../app/layout/initials";
import { useApiResource } from "../../app/use-api-resource";
import { useT } from "../../i18n/hooks";
import { Avatar, AvatarStack, Button, Icon, Badge, Modal, cx, Tooltip } from "../../ui";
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
  directoryPath?: string;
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
export function AvatarBar({ peers, self, max = MAX_AVATARS, follow, directoryPath }: Props) {
  const t = useT("common");
  const trigger = useRef<HTMLButtonElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const { resource } = useApiResource(focus && directoryPath ? directoryPath : null, Directory);
  const actors = actorsOf(peers, self);
  if (actors.length === 0 && self === null) return null;
  const visible = actors.length > max ? actors.slice(0, Math.max(0, max - 1)) : actors;
  const hidden = actors.slice(visible.length);
  const followedKey = follow?.following ? keyOf(follow.following.actor) : null;

  const interactive = (avatar: ReactElement, actor: PresenceActor | null) =>
    follow ? (
      <button
        type="button"
        className="pr-avatars__btn"
        aria-haspopup="dialog"
        onClick={(event) => {
          trigger.current = event.currentTarget;
          setFocus(actor ? keyOf(actor) : "all");
        }}
      >
        {avatar}
      </button>
    ) : (
      avatar
    );

  const online = new Set(actors.map(({ actor }) => keyOf(actor)));
  if (self) online.add(keyOf(self));
  const offline =
    resource.status === "ready"
      ? resource.data.filter((person) => !online.has("user:" + person.id))
      : [];
  const person = (actor: PresenceActor, peer?: PeerPresence) => {
    const followed = followedKey === keyOf(actor);
    return (
      <div key={keyOf(actor)} className={cx("pr-person", focus === keyOf(actor) && "is-focus")}>
        <Avatar
          name={actor.name}
          aria-hidden="true"
          color={!peer ? "me" : actor.color === "agent" ? undefined : actor.color}
          agent={actor.kind === "agent"}
          initials={initialsOf(actor.name, "")}
        />
        <div className="pr-person__info">
          <b>{actor.name}</b> {!peer && <Badge>{t("workspaces.members.you")}</Badge>}
          {actor.kind === "agent" && <Badge tone="agent">{t("thread.agent")}</Badge>}
          <div className="pr-state">
            {peer?.spotlight
              ? t("follow.presenting", { name: actorLabel(actor) })
              : t("presence.online")}
          </div>
        </div>
        {peer && follow && (
          <Button
            size="sm"
            variant={followed ? "primary" : "default"}
            aria-pressed={followed}
            aria-label={
              followed ? t("follow.stopFollowing") : t("follow.follow", { name: actorLabel(actor) })
            }
            onClick={() => {
              if (followed) follow.stop();
              else follow.follow(peer);
            }}
          >
            <Icon name="cursor" />
            {followed ? t("presence.following") : t("presence.follow")}
          </Button>
        )}
      </div>
    );
  };
  return (
    <>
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
                actor,
              )}
            </Tooltip>
          );
        })}
        {hidden.length > 0 ? (
          <Tooltip content={hidden.map(({ actor }) => actor.name).join(", ")} placement="bottom">
            {interactive(
              <Avatar
                name={t("presence.more", { count: hidden.length })}
                initials={`+${hidden.length}`}
                className="pr-avatars__more"
                style={MORE_STYLE}
              />,
              null,
            )}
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
              self,
            )}
          </Tooltip>
        ) : null}
      </AvatarStack>
      {follow && (
        <Modal
          open={focus !== null}
          onOpenChange={(open) => {
            if (!open) setFocus(null);
          }}
          finalFocus={trigger}
          title={t("presence.title")}
          size="sm"
        >
          <div className="pr-people">
            <div className={cx("pr-spotlight", follow.spotlighting && "is-active")}>
              <div className="pr-spotlight__row">
                <Icon name="spotlight" />
                <div>
                  <b>{t("follow.spotlightMe")}</b>
                  <div className="pr-sub">
                    {follow.spotlighting ? t("presence.active") : t("presence.description")}
                  </div>
                </div>
              </div>
              <Button
                block
                variant={follow.spotlighting ? "default" : "primary"}
                onClick={() => follow.spotlight(!follow.spotlighting)}
              >
                <Icon name={follow.spotlighting ? "stop" : "spotlight"} />
                {follow.spotlighting ? t("follow.stopSpotlight") : t("presence.start")}
              </Button>
              <div className="pr-sub">{t("presence.leave")}</div>
            </div>
            <div className="pr-label">{t("presence.here", { count: online.size })}</div>
            <div>
              {self && person(self)}
              {actors.map((peer) => person(peer.actor, peer))}
            </div>
            {directoryPath && resource.status === "error" && (
              <div role="status">{t("presence.unavailable")}</div>
            )}
            {offline.length > 0 && (
              <>
                <div className="pr-label">{t("presence.offline")}</div>
                <div>
                  {offline.map((member) => (
                    <div key={member.id} className="pr-person">
                      <Avatar
                        aria-hidden="true"
                        name={member.name}
                        initials={initialsOf(member.name, "")}
                        style={MORE_STYLE}
                      />
                      <div className="pr-person__info">
                        <b>{member.name}</b>
                        <div className="pr-state is-offline">{t("presence.offline")}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
const Directory = z.array(z.object({ id: z.string(), name: z.string() }));
