import { useT } from "../../i18n/hooks";
import { Button, EmptyState, PageView } from "../../ui";

export type ReloadRequiredProps = {
  /** Leaves the project, for example back to its workspace. */
  onLeave: () => void;
  /** Reloads the app so it picks up the newer version; the page reload by default. */
  onReload?: () => void;
};

/**
 * Blocking screen for a document written by a newer schema than this build knows (02 §4). It is
 * a full page, and the only ways out are reloading or leaving the project.
 */
export function ReloadRequired({
  onLeave,
  onReload = () => {
    window.location.reload();
  },
}: ReloadRequiredProps) {
  const t = useT("common");
  return (
    <PageView
      open
      onOpenChange={(open) => {
        if (!open) onLeave();
      }}
      title={t("editor.reload.pageTitle")}
      backLabel={t("editor.reload.back")}
    >
      <EmptyState
        icon="replay"
        title={t("editor.reload.title")}
        action={
          <Button variant="primary" onClick={onReload}>
            {t("editor.reload.action")}
          </Button>
        }
      >
        {t("editor.reload.body")}
      </EmptyState>
    </PageView>
  );
}
