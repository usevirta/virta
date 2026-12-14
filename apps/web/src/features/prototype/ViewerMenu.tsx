import { useT } from "../../i18n/hooks";
import { Button, Icon, Kbd, Menu, Segmented } from "../../ui";
import { ShareButton } from "./ShareButton";
import type { LayoutMode } from "./layout";
import type { StartingPoint } from "@virta/schema";

export function ViewerMenu({
  container,
  variant,
  title,
  subtitle,
  layout,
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
  container: HTMLElement | null;
  variant: "bar" | "sheet";
  title: string;
  subtitle: string;
  layout?: { mode: LayoutMode; setMode: (mode: LayoutMode) => void; viewport: string };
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
  const sheet = variant === "sheet";
  return (
    <header className={sheet ? "pv-sheet" : "pv-bar"}>
      {!sheet && (
        <>
          <Button
            icon
            variant="ghost"
            aria-label={t("viewer.close")}
            tip={t("viewer.close")}
            kbd={t("viewer.esc")}
            onClick={close}
          >
            <Icon name="close" />
          </Button>
          <div className="pv-name">
            {title}
            <small aria-live="polite">{subtitle}</small>
          </div>
        </>
      )}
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
          <Menu
            container={container}
            aria-label={t("viewer.flows")}
            trigger={
              <Button size="sm" variant="ghost">
                <Icon name="flow" />
                {t("viewer.flows")}
                <Icon name="chevD" size="sm" />
              </Button>
            }
            items={points.map((point) => ({
              label: point.name,
              checked: point.id === selected,
              onSelect: () => choose(point),
            }))}
          />
        )}
      </div>
      {layout && (
        <Segmented<LayoutMode>
          aria-label={t("viewer.layout")}
          value={layout.mode}
          onValueChange={layout.setMode}
          options={[
            { value: "fit", label: t("viewer.fit") },
            { value: "designed", label: t("viewer.designed", { viewport: layout.viewport }) },
          ]}
        />
      )}
      <div className="pv-end">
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
        {document.fullscreenEnabled && (
          <Button
            size="sm"
            icon={!sheet}
            variant="ghost"
            aria-label={t("shell.present")}
            onClick={present}
          >
            <Icon name="present" />
            {sheet && t("shell.present")}
          </Button>
        )}
        {sheet ? (
          <Button variant="ghost" onClick={close}>
            <Icon name="close" />
            {t("viewer.close")}
          </Button>
        ) : (
          <ShareButton path={sharePath} />
        )}
      </div>
    </header>
  );
}

export function ViewerHints() {
  const t = useT("common");
  return (
    <footer className="pv-foot">
      <span>
        <Kbd>{t("viewer.click")}</Kbd>
        {t("viewer.hintHotspots")}
      </span>
      <span>
        <Kbd>{t("viewer.left")}</Kbd>
        {t("viewer.hintBack")}
      </span>
      <span>
        <Kbd>{t("viewer.r")}</Kbd>
        {t("viewer.hintRestart")}
      </span>
      <span>
        <Kbd>{t("viewer.esc")}</Kbd>
        {t("viewer.hintClose")}
      </span>
    </footer>
  );
}
