import { useT } from "../i18n/hooks";
import { Button, Icon } from "../ui";
import { useShell } from "./shell-context";

/** Present and Share; each stays disabled until its feature provides the action. */
export function ProjectActions() {
  const t = useT("common");
  const { config } = useShell();
  return (
    <>
      <Button
        icon
        variant="ghost"
        aria-label={t("shell.present")}
        tip={config.onPresent ? t("shell.present") : undefined}
        disabled={!config.onPresent}
        onClick={config.onPresent}
      >
        <Icon name="play" />
      </Button>
      <Button variant="primary" disabled={!config.onShare} onClick={config.onShare}>
        <Icon name="share" />
        {t("shell.share")}
      </Button>
    </>
  );
}
