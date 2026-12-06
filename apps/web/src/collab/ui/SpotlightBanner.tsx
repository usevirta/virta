import { initialsOf } from "../../app/layout/initials";
import { useT } from "../../i18n/hooks";
import { Avatar, Button, Icon } from "../../ui";
import { actorColorVars, actorLabel } from "./peer-style";
import type { FollowApi } from "../follow";
import "./presence.css";

type Props = { follow: Pick<FollowApi, "following" | "spotlighting" | "stop" | "spotlight"> };

/** Private-use placeholder that marks where the bold name goes in a translated sentence. */
const NAME_SLOT = "\uE000";

/**
 * Follow and spotlight on the canvas (mock shell.js `updateFollow` `.bd-follow`, the spotlight
 * live chip of agents-whiteboard.js): while following, a frame in the followed actor's color and
 * a banner to stop; while presenting, a chip to end the spotlight.
 */
export function SpotlightBanner({ follow }: Props) {
  const t = useT("common");
  const { following, spotlighting } = follow;
  if (following) {
    const { actor, reason } = following;
    const name = actorLabel(actor);
    const sentence =
      reason === "spotlight"
        ? t("follow.presenting", { name: NAME_SLOT })
        : t("follow.following", { name: NAME_SLOT });
    const [before = "", after = ""] = sentence.split(NAME_SLOT);
    return (
      <div className="pr-follow-wrap" style={actorColorVars(actor)}>
        <div className="pr-follow-frame" aria-hidden="true" />
        <div className="pr-follow" role="status">
          <Avatar
            name={actor.name}
            initials={initialsOf(actor.name, "")}
            color={actor.color === "agent" ? undefined : actor.color}
            agent={actor.kind === "agent"}
            size="sm"
            aria-hidden="true"
            role="presentation"
          />
          <span className="pr-follow__text">
            {before}
            <b>{name}</b>
            {after}
          </span>
          <Button size="sm" variant="ghost" onClick={follow.stop}>
            {t("follow.stop")}
          </Button>
        </div>
      </div>
    );
  }
  if (spotlighting) {
    return (
      <div className="pr-spot" role="status">
        <Icon name="spotlight" />
        <span>{t("follow.spotlightOn")}</span>
        <Button
          size="sm"
          variant="soft"
          onClick={() => {
            follow.spotlight(false);
          }}
        >
          {t("follow.stop")}
        </Button>
      </div>
    );
  }
  return null;
}
