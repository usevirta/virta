import { useT } from "../i18n/hooks";
import { Button, Icon } from "../ui";
import { Breadcrumb } from "./Breadcrumb";
import { useShell } from "./shell-context";

/** Board navigation and playback above the read-only canvas. */
export function CompactLayout() {
  const t = useT("common");
  const { config } = useShell();
  return (
    <header className="compact-top">
      <Breadcrumb />
      <Button
        icon
        variant="ghost"
        aria-label={t("shell.present")}
        disabled={!config.onPresent}
        onClick={config.onPresent}
      >
        <Icon name="play" />
      </Button>
    </header>
  );
}
