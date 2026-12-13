import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useApi } from "../../app/api-context";
import { useT } from "../../i18n/hooks";
import { Button } from "../../ui";
import {
  invitationQuery,
  LoginConfigSchema,
  parseAuthError,
  type LoginConfig,
} from "./auth-schemas";
import { AuthLayout } from "./AuthLayout";
import { LoginCard } from "./LoginCard";

/** Sign-in screen: brand panel on the left, the form on the right. */
export function LoginPage() {
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const [authError] = useState(() => parseAuthError(params.get("authError")));
  const t = useT("common");
  const [config, setConfig] = useState<LoginConfig | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!params.has("authError")) return;
    const next = new URLSearchParams(params);
    next.delete("authError");
    setParams(next, { replace: true });
  }, [params, setParams]);

  useEffect(() => {
    let cancelled = false;
    api.json("GET", "/auth/config", LoginConfigSchema).then(
      (enabled) => {
        if (!cancelled) setConfig(enabled);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, attempt]);

  return (
    <AuthLayout>
      {config ? (
        <LoginCard {...config} authError={authError} invitation={invitationQuery(params)} />
      ) : failed ? (
        <>
          <p role="alert">{t("auth.unavailable.title")}</p>
          <Button
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            {t("auth.unavailable.retry")}
          </Button>
        </>
      ) : (
        <p role="status">{t("auth.loading")}</p>
      )}
    </AuthLayout>
  );
}
