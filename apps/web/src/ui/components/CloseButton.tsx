import { Dialog } from "radix-ui";
import { useT } from "../../i18n/hooks";
import { Icon } from "../icons";
import { Button } from "./Button";

/** Close button of dialogs and drawers; its label comes from the ui namespace. */
export function CloseButton() {
  const t = useT("ui");
  return (
    <Dialog.Close asChild>
      <Button icon variant="ghost" size="sm" aria-label={t("close")}>
        <Icon name="close" />
      </Button>
    </Dialog.Close>
  );
}
