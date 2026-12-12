import { useT } from "../../i18n/hooks";
import { Button, Icon, Kbd, Select } from "../../ui";
import { ShareButton } from "./ShareButton";
import type { StartingPoint } from "@virta/schema";

export function ViewerMenu({
  title,
  subtitle,
  points,
  selected,
  back,
  restart,
  close,
  choose,
  present,
  sharePath,
  commenting,
  toggleComments,
  pinned,
  toggle,
}: {
  title: string;
  subtitle: string;
  points: StartingPoint[];
  selected: string;
  back: (() => void) | null;
  restart: () => void;
  close: () => void;
  choose: (point: StartingPoint) => void;
  sharePath: string | null;
  commenting: boolean;
  toggleComments: (() => void) | undefined;
  pinned: boolean;
  toggle: () => void;
  present: () => void;
}) {
  const t = useT("common");
  return (
    <header className="pv-bar">
      <Button variant="ghost" aria-label={t("viewer.close")} onClick={close}>
        <Icon name="close" />
      </Button>
      <div className="pv-name">
        {title}
        <small aria-live="polite">{subtitle}</small>
      </div>
      <div className="pv-actions">
        <Button size="sm" variant="ghost" disabled={!back} onClick={back ?? undefined}>
          <Icon name="arrowLeft" />
          {t("viewer.back")}
        </Button>
        <Button size="sm" variant="ghost" onClick={restart}>
          <Icon name="replay" />
          {t("viewer.restart")}
        </Button>
        {points.length > 0 && (
          <Select
            size="sm"
            aria-label={t("viewer.flows")}
            value={selected}
            onChange={(event) => {
              const point = points.find((p) => p.id === event.currentTarget.value);
              if (point) choose(point);
            }}
          >
            <option disabled value="">
              {t("viewer.flows")}
            </option>
            {points.map((point) => (
              <option key={point.id} value={point.id}>
                {point.name}
              </option>
            ))}
          </Select>
        )}
      </div>
      <Button size="sm" variant="ghost" active={pinned} onClick={toggle}>
        <Icon name="target" />
        {t("viewer.hotspots")}
      </Button>
      {toggleComments && (
        <Button
          size="sm"
          variant="ghost"
          active={commenting}
          aria-pressed={commenting}
          onClick={toggleComments}
        >
          <Icon name="comment" />
          {t("viewer.comment")}
        </Button>
      )}
      <Button variant="ghost" aria-label={t("shell.present")} onClick={present}>
        <Icon name="present" />
      </Button>
      <ShareButton path={sharePath} />
    </header>
  );
}

export function ViewerHints() {
  const t = useT("common");
  return (
    <footer className="pv-foot">
      <span>
        <Kbd>{t("viewer.left")}</Kbd> {t("viewer.back")}
      </span>
      <span>
        <Kbd>{t("viewer.r")}</Kbd> {t("viewer.restart")}
      </span>
      <span>
        <Kbd>{t("viewer.esc")}</Kbd> {t("viewer.close")}
      </span>
    </footer>
  );
}
