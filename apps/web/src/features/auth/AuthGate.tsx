import { type ReactNode } from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, EmptyState } from "../../ui";
import { useAuth, type AuthState } from "./auth-context";
import "./auth.css";

type Settled = Exclude<AuthState, { status: "loading" } | { status: "error" }>;

/** Shows a status screen until the session is known, then hands the settled state to its child. */
export function AuthGate({ children }: { children: (state: Settled) => ReactNode }) {
  const t = useT("common");
  const message = useErrorMessage();
  const { state, reload } = useAuth();

  if (state.status === "loading") {
    return (
      <div className="auth-status" role="status">
        {t("auth.loading")}
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="auth-status">
        <EmptyState
          icon="cloudOff"
          title={t("auth.unavailable.title")}
          action={
            <Button variant="primary" onClick={reload}>
              {t("auth.unavailable.retry")}
            </Button>
          }
          role="alert"
        >
          {message(state.error)}
        </EmptyState>
      </div>
    );
  }
  return children(state);
}
