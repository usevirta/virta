import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useApi } from "../../app/api-context";
import { ProvidersSchema, parseAuthError, type OAuthProvider } from "./auth-schemas";
import { AuthLayout } from "./AuthLayout";
import { LoginCard } from "./LoginCard";

/** Sign-in screen: brand panel on the left, the form on the right. */
export function LoginPage() {
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const [authError] = useState(() => parseAuthError(params.get("authError")));
  const [providers, setProviders] = useState<readonly OAuthProvider[]>([]);

  useEffect(() => {
    if (!params.has("authError")) return;
    const next = new URLSearchParams(params);
    next.delete("authError");
    setParams(next, { replace: true });
  }, [params, setParams]);

  useEffect(() => {
    let cancelled = false;
    api.json("GET", "/auth/providers", ProvidersSchema).then(
      (enabled) => {
        if (!cancelled) setProviders(enabled);
      },
      () => {
        // The email link works without the list; social buttons simply stay hidden.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api]);

  return (
    <AuthLayout>
      <LoginCard providers={providers} authError={authError} />
    </AuthLayout>
  );
}
