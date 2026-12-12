import { useContext } from "react";
import { useT } from "../../i18n/hooks";
import { Button, Icon, useToast } from "../../ui";
import { ShareNavigation } from "../share/share-navigation";

export function ShareButton({ path, block = false }: { path: string | null; block?: boolean }) {
  const t = useT("common");
  const toast = useToast();
  if (useContext(ShareNavigation)) return null;
  async function copy() {
    if (!path) return;
    try {
      await navigator.clipboard.writeText(new URL(path, window.location.origin).href);
      toast({ message: t("viewer.copied"), icon: "check" });
    } catch {
      toast({ message: t("viewer.copyFailed"), icon: "warning" });
    }
  }
  return (
    <Button
      size="sm"
      block={block}
      disabled={!path}
      onClick={() => void copy()}
      tip={block ? undefined : t("viewer.copyLink")}
    >
      <Icon name="link" />
      {block ? t("viewer.copyLink") : t("viewer.share")}
    </Button>
  );
}
