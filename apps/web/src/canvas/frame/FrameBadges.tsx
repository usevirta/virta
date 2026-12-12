import { useT } from "../../i18n/hooks";
import { LockIndicator } from "../../locks/LockIndicator";
import { Icon, Tooltip } from "../../ui";
import { MAX_AUTO_HEIGHT, type FrameError } from "./FrameHost";
import type { LockHolderInfo } from "../../locks/holder";

type Props = {
  /** Someone else holds the page lock. */
  lockedBy: LockHolderInfo | null;
  errors: readonly FrameError[];
  /** Errors reported beyond the kept list (rate limit, cap). */
  suppressed: number;
  /** Auto height hit `MAX_AUTO_HEIGHT`. */
  capped: boolean;
  /** The page navigated away from its document and was loaded again. */
  navigated?: boolean;
  /** The render origin could not be reached: frames cannot render. */
  unavailable?: boolean;
  /** Where the snapshot replay stopped (`actionIndex` from 0, null outside any action). */
  snapshotFailure?: { actionIndex: number | null; reason: string } | null;
};

/** Errors listed in the tooltip; the rest are counted. */
export const LISTED_ERRORS = 5;
/** Longest error message shown in the tooltip (the tooltip is one line per error). */
const MESSAGE_CHARS = 90;

const shorten = (text: string) =>
  text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS - 1)}…` : text;

/**
 * Badges of a frame label (03 · Frame): lock holder, page JS errors, failed snapshot with the
 * broken action, blocked navigation, capped auto height.
 */
export function FrameBadges({
  lockedBy,
  errors,
  suppressed,
  capped,
  unavailable,
  navigated,
  snapshotFailure,
}: Props) {
  const t = useT("common");
  const warnings = errors.filter((error) => error.kind === "warning");
  const failures = errors.filter((error) => error.kind !== "warning");
  const total = failures.length + suppressed;
  if (
    !lockedBy &&
    total === 0 &&
    warnings.length === 0 &&
    !capped &&
    !unavailable &&
    !navigated &&
    !snapshotFailure
  )
    return null;
  const listed = failures.slice(-LISTED_ERRORS);
  const more = total - listed.length;
  return (
    <>
      {lockedBy ? <LockIndicator holder={lockedBy} variant="badge" /> : null}
      {total > 0 ? (
        <Tooltip
          placement="top"
          content={
            <span className="fr-errors">
              {listed.map((error, index) => (
                <span key={index} className="fr-errors__item">
                  {error.line === undefined
                    ? shorten(error.message)
                    : t("canvas.frame.errorAt", {
                        message: shorten(error.message),
                        line: error.line,
                      })}
                </span>
              ))}
              {more > 0 ? (
                <span className="fr-errors__more">
                  {t("canvas.frame.errorsMore", { count: more })}
                </span>
              ) : null}
            </span>
          }
        >
          <span
            className="fr-badge fr-badge--error"
            tabIndex={0}
            role="img"
            aria-label={t("canvas.frame.jsErrors", { count: total })}
            data-testid="frame-errors"
          >
            <Icon name="error" />
            <span className="fr-badge__t">{t("canvas.frame.jsError")}</span>
          </span>
        </Tooltip>
      ) : null}
      {warnings.length > 0 && (
        <Tooltip
          placement="top"
          content={warnings.slice(-LISTED_ERRORS).map((warning, index) => (
            <span key={index} className="fr-errors__item">
              {t("canvas.frame.iconUnavailable", { name: shorten(warning.message) })}
            </span>
          ))}
        >
          <span
            className="fr-badge fr-badge--warn"
            tabIndex={0}
            role="img"
            aria-label={t("canvas.frame.iconWarning", { count: warnings.length })}
          >
            <Icon name="warning" />
            <span className="fr-badge__t">
              {t("canvas.frame.iconWarning", { count: warnings.length })}
            </span>
          </span>
        </Tooltip>
      )}
      {snapshotFailure ? <SnapshotFailureBadge failure={snapshotFailure} /> : null}
      {navigated ? (
        <Tooltip placement="top" content={t("canvas.frame.navigatedTip")}>
          <span
            className="fr-badge fr-badge--error"
            tabIndex={0}
            role="img"
            aria-label={t("canvas.frame.navigatedTip")}
            data-testid="frame-navigated"
          >
            <Icon name="error" />
            <span className="fr-badge__t">{t("canvas.frame.navigated")}</span>
          </span>
        </Tooltip>
      ) : null}
      {unavailable ? (
        <span className="fr-badge fr-badge--warn" role="status">
          <Icon name="cloudOff" />
          <span className="fr-badge__t">{t("canvas.frame.unavailable")}</span>
        </span>
      ) : null}
      {capped ? (
        <Tooltip placement="top" content={t("canvas.frame.cappedTip", { max: MAX_AUTO_HEIGHT })}>
          <span
            className="fr-badge fr-badge--warn"
            tabIndex={0}
            role="img"
            aria-label={t("canvas.frame.cappedTip", { max: MAX_AUTO_HEIGHT })}
          >
            <Icon name="warning" />
            <span className="fr-badge__t">{t("canvas.frame.capped")}</span>
          </span>
        </Tooltip>
      ) : null}
    </>
  );
}

function SnapshotFailureBadge({
  failure: { actionIndex, reason },
}: {
  failure: NonNullable<Props["snapshotFailure"]>;
}) {
  const t = useT("common");
  // Actions are numbered from 1 for people.
  const tip =
    actionIndex === null
      ? t("canvas.frame.snapshotFailedTip", { reason: shorten(reason) })
      : t("canvas.frame.snapshotFailedAt", { index: actionIndex + 1, reason: shorten(reason) });
  return (
    <Tooltip placement="top" content={tip}>
      <span
        className="fr-badge fr-badge--error"
        tabIndex={0}
        role="img"
        aria-label={tip}
        data-testid="frame-snapshot-error"
      >
        <Icon name="error" />
        <span className="fr-badge__t">{t("canvas.frame.snapshotFailed")}</span>
      </span>
    </Tooltip>
  );
}
