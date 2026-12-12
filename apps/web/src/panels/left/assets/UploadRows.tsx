import { useErrorMessage } from "../../../app/use-error-message";
import { useT } from "../../../i18n/hooks";
import { Button, cx, Icon } from "../../../ui";
import { useBytes } from "./asset-helpers";
import { cancellable, type UploadRow } from "./useUpload";

/** Uploads in progress or failed, with their progress, a Cancel or a Dismiss. */
export function UploadRows({
  uploads,
  onDismiss,
  onCancel,
}: {
  uploads: readonly UploadRow[];
  onDismiss: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  const t = useT("common");
  const bytes = useBytes();
  const message = useErrorMessage();
  const failureText = (row: UploadRow) => {
    switch (row.error) {
      case "unsupported":
        return t("assets.unsupported");
      case "tooLarge":
        return row.limit === null
          ? t("assets.failure.tooLarge")
          : t("assets.failure.tooLargeLimit", { size: bytes(row.limit) });
      case "mime":
        return t("assets.failure.mime");
      case "rejected":
        return t("assets.failure.rejected");
      default:
        return message(row.error);
    }
  };
  return uploads.map((row) => {
    const failed = row.stage === "error";
    const action = failed ? "dismiss" : cancellable(row.stage) ? "cancel" : null;
    return (
      <div
        key={row.id}
        className={cx("as-upload", row.stage === "done" && "is-done", failed && "is-error")}
        role="status"
        aria-label={row.name}
      >
        <span className="as-upload__ic">
          <Icon name={failed ? "warning" : row.stage === "done" ? "checkCircle" : "upload"} />
        </span>
        <div className="as-upload__main">
          <div className="as-upload__top">
            <span className="v-ellipsis">{row.name}</span>
            <span className="v-micro">{bytes(row.size)}</span>
          </div>
          {failed ? null : (
            <div
              className="as-bar"
              role="progressbar"
              aria-label={t(`assets.stage.${row.stage}`)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(row.progress * 100)}
            >
              <i style={{ width: `${Math.max(2, Math.round(row.progress * 100))}%` }} />
            </div>
          )}
          <div className="v-micro">
            {failed ? failureText(row) : t(`assets.stage.${row.stage}`)}
          </div>
        </div>
        {action === null ? null : (
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={action === "cancel" ? t("assets.cancel") : t("assets.dismiss")}
            onClick={() => {
              if (action === "cancel") onCancel(row.id);
              else onDismiss(row.id);
            }}
          >
            <Icon name="close" />
          </Button>
        )}
      </div>
    );
  });
}
