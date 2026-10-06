import { useEffect, useRef, useState } from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Text } from "../../ui";
import { useCountdown } from "./useCountdown";
import type { ApiErrorCode } from "../../app/api-client";
import "./auth.css";

const RESEND_COOLDOWN_SECONDS = 30;

export type SentPanelProps = {
  email: string;
  /** Requests another link; resolves to the failure, or null on success. */
  onResend: () => Promise<{ code: ApiErrorCode } | null>;
  onBack: () => void;
};

/** "Check your inbox": focus lands on the title so screen readers announce the change. */
export function SentPanel({ email, onResend, onBack }: SentPanelProps) {
  const t = useT("common");
  const errorMessage = useErrorMessage();
  const titleRef = useRef<HTMLSpanElement>(null);
  const { remaining, start } = useCountdown();
  const [notice, setNotice] = useState<
    { kind: "resent" } | { kind: "error"; code: ApiErrorCode } | null
  >(null);

  useEffect(() => {
    titleRef.current?.focus();
    start(RESEND_COOLDOWN_SECONDS);
  }, [start]);

  async function resend() {
    if (remaining > 0) return;
    setNotice(null);
    const failure = await onResend();
    if (failure) {
      setNotice({ kind: "error", code: failure.code });
      return;
    }
    setNotice({ kind: "resent" });
    start(RESEND_COOLDOWN_SECONDS);
  }

  return (
    <div className="auth-sent">
      <div className="auth-sent__art" aria-hidden="true">
        <Icon name="mail" />
        <i />
      </div>
      <Text as="h1" variant="display" tabIndex={-1} ref={titleRef}>
        {t("auth.sent.title")}
      </Text>
      <p className="v-muted auth-lead">
        {t("auth.sent.leadBefore")} <strong className="auth-email">{email}</strong>
        {t("auth.sent.leadAfter")}
      </p>
      <div className="auth-sent__acts">
        <Button
          className="auth-btn"
          aria-disabled={remaining > 0 || undefined}
          onClick={() => void resend()}
        >
          {remaining > 0 ? t("auth.sent.resendIn", { seconds: remaining }) : t("auth.sent.resend")}
        </Button>
      </div>
      <div role="status" className="auth-notice">
        {notice?.kind === "resent" ? t("auth.sent.resent", { email }) : null}
      </div>
      <div role="alert" className="auth-notice auth-notice--error">
        {notice?.kind === "error" ? errorMessage(notice.code) : null}
      </div>
      <Button variant="ghost" size="sm" onClick={onBack}>
        <Icon name="arrowLeft" />
        {t("auth.sent.back")}
      </Button>
    </div>
  );
}
