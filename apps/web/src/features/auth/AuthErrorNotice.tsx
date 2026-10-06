import { useErrorMessage } from "../../app/use-error-message";
import { Icon } from "../../ui";
import type { AuthError } from "./auth-schemas";
import "./auth.css";

/** Failure handed back by the OAuth callback; the code comes from a fixed allowlist. */
export function AuthErrorNotice({ code }: { code: AuthError }) {
  const message = useErrorMessage();
  return (
    <p className="auth-error auth-error--banner" role="alert">
      <Icon name="warning" />
      <span>{message(code)}</span>
    </p>
  );
}
