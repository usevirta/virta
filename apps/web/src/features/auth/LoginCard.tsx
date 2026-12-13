import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { z } from "zod";
import { isApiError, type ApiErrorCode } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { useErrorMessage } from "../../app/use-error-message";
import { useLocale, useT } from "../../i18n/hooks";
import { Button, Field, Icon, Text } from "../../ui";
import { type AuthError, type OAuthProvider } from "./auth-schemas";
import { AuthErrorNotice } from "./AuthErrorNotice";
import { ProviderIcon } from "./ProviderIcon";
import { SentPanel } from "./SentPanel";
import "./auth.css";

type LinkFailure = { code: ApiErrorCode; retryAfterSeconds?: number };
type FormError =
  LinkFailure | { code: "emailRequired" | "emailInvalid"; retryAfterSeconds?: undefined };

/** Form state machine: idle, sending, sent (the "check your inbox" screen) and error. */
type Status =
  { name: "idle" } | { name: "sending" } | { name: "sent" } | { name: "error"; error: FormError };

const EmailSchema = z.email().max(254);

export type LoginCardProps = {
  /** OAuth providers enabled on the server. */
  providers: readonly OAuthProvider[];
  magicLink?: boolean;
  oidcDisplayName?: string | null;
  invitation?: string;
  /** Failure reported by an OAuth callback, shown above the form. */
  authError?: AuthError | null;
  /** Starts an OAuth flow; defaults to a full-page navigation to the API. */
  onOAuthStart?: (url: string) => void;
};

function navigate(url: string): void {
  window.location.assign(url);
}

export function LoginCard({
  providers,
  magicLink = true,
  oidcDisplayName = null,
  invitation = "",
  authError = null,
  onOAuthStart = navigate,
}: LoginCardProps) {
  const t = useT("common");
  const api = useApi();
  const { locale } = useLocale();
  const errorMessage = useErrorMessage();
  const emailId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>({ name: "idle" });
  const focusAfterBack = useRef(false);

  useEffect(() => {
    if (focusAfterBack.current && status.name === "idle") {
      focusAfterBack.current = false;
      inputRef.current?.focus();
    }
  }, [status.name]);

  async function requestLink(): Promise<LinkFailure | null> {
    try {
      await api.send("POST", "/auth/magic-link", { email: email.trim(), locale });
      return null;
    } catch (error) {
      return isApiError(error)
        ? { code: error.code, retryAfterSeconds: error.retryAfterSeconds }
        : { code: "internal" };
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (status.name === "sending") return;
    const value = email.trim();
    const check = EmailSchema.safeParse(value);
    if (!check.success) {
      setStatus({ name: "error", error: { code: value ? "emailInvalid" : "emailRequired" } });
      inputRef.current?.focus();
      return;
    }
    setStatus({ name: "sending" });
    const failure = await requestLink();
    setStatus(failure ? { name: "error", error: failure } : { name: "sent" });
  }

  if (status.name === "sent") {
    return (
      <SentPanel
        email={email.trim()}
        onResend={requestLink}
        onBack={() => {
          focusAfterBack.current = true;
          setStatus({ name: "idle" });
        }}
      />
    );
  }

  const sending = status.name === "sending";
  const error = status.name === "error" ? status.error : null;

  function describe(failure: FormError): string {
    if (failure.code === "emailRequired") return t("auth.login.error.emailRequired");
    if (failure.code === "emailInvalid") return t("auth.login.error.emailInvalid");
    return errorMessage(failure.code);
  }

  return (
    <>
      <Text as="h1" variant="display">
        {t("auth.login.title")}
      </Text>
      <p className="v-muted auth-lead">{t("auth.login.lead")}</p>
      {authError ? <AuthErrorNotice code={authError} /> : null}
      {magicLink ? (
        <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
          <label className="v-label" htmlFor={emailId}>
            {t("auth.login.emailLabel")}
          </label>
          <Field
            className="auth-field"
            pre={<Icon name="mail" />}
            ref={inputRef}
            id={emailId}
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder={t("auth.login.emailPlaceholder")}
            value={email}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
          <div id={errorId} role="alert" className="auth-error-slot">
            {error ? (
              <p className="auth-error">
                <Icon name="warning" />
                <span>
                  <span>{describe(error)}</span>
                  {error.retryAfterSeconds ? (
                    <span className="auth-error__hint">
                      {t("auth.login.retryIn", { seconds: error.retryAfterSeconds })}
                    </span>
                  ) : null}
                </span>
              </p>
            ) : null}
          </div>
          <Button
            type="submit"
            variant="primary"
            block
            className="auth-btn"
            aria-disabled={sending || undefined}
          >
            <Icon name="send" />
            {sending ? t("auth.login.sending") : t("auth.login.submit")}
          </Button>
          <p role="status" className="v-visually-hidden">
            {sending ? t("auth.login.sendingStatus") : null}
          </p>
        </form>
      ) : null}
      {magicLink && (oidcDisplayName || providers.length > 0) ? (
        <div className="auth-or">
          <span>{t("auth.login.orContinueWith")}</span>
        </div>
      ) : null}
      {oidcDisplayName ? (
        <Button
          type="button"
          block
          variant={magicLink ? "default" : "primary"}
          className="auth-btn"
          onClick={() => onOAuthStart(api.url(`/auth/oauth/oidc/start${invitation}`))}
        >
          {t("auth.providers.oidc", { provider: oidcDisplayName })}
        </Button>
      ) : null}
      {providers.length > 0 ? (
        <div className="v-grid2">
          {providers.map((provider) => (
            <Button
              key={provider}
              className="auth-btn"
              onClick={() => {
                onOAuthStart(api.url(`/auth/oauth/${provider}/start${invitation}`));
              }}
            >
              <ProviderIcon provider={provider} />
              {t(`auth.providers.${provider}`)}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  );
}
