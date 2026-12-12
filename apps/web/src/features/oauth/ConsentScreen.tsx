import { MCP_SCOPES, requiresOptIn, type McpScope, can, effectiveScopes } from "@virta/schema";
import { useEffect, useId, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Badge, Button, Checkbox, EmptyState, Icon, Logo, Select } from "../../ui";
import { useUser } from "../auth/auth-context";
import { AuthGate } from "../auth/AuthGate";
import { AuthLayout } from "../auth/AuthLayout";
import { readLastWorkspace } from "../workspaces/last-workspace";
import { useWorkspaces } from "../workspaces/workspaces-context";
import { WorkspacesProvider } from "../workspaces/WorkspacesProvider";
import { clearOAuthResume, rememberOAuthResume } from "./oauth-resume";
import "./oauth.css";

const AuthorizationRequestSchema = z.object({
  clientId: z.string(),
  clientName: z.string(),
  verified: z.boolean(),
  redirectUri: z.string(),
  localRedirect: z.boolean(),
  scopes: z.array(z.enum(MCP_SCOPES)),
});
type AuthorizationRequest = z.infer<typeof AuthorizationRequestSchema>;
const RedirectSchema = z.object({ redirectTo: z.string() });

/** Errors the authorization endpoint reports before the client's redirect URI is trusted. */
const KNOWN_ERRORS = ["invalid_client", "invalid_redirect_uri"] as const;
type KnownError = (typeof KNOWN_ERRORS)[number];
const isKnownError = (value: string): value is KnownError =>
  (KNOWN_ERRORS as readonly string[]).includes(value);

/** Leaving the app for the client's redirect URI; replaceable in tests. */
export const consentNavigation = {
  assign(url: string): void {
    window.location.assign(url);
  },
};

const LOGIN_PATH = "/login";

/** The host of a URL, or the value itself when it is not one (an opaque client id). */
function hostOf(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}

/**
 * `/oauth/consent`: where the authorization endpoint sends the browser. Signed-out visitors sign
 * in first and come back here (the request is remembered for a few minutes).
 */
export function OAuthConsentRoute() {
  return (
    <AuthGate>
      {(state) =>
        state.status === "authenticated" ? (
          <WorkspacesProvider>
            <ConsentScreen />
          </WorkspacesProvider>
        ) : (
          <SignInFirst />
        )
      }
    </AuthGate>
  );
}

function SignInFirst() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  useEffect(() => {
    if (params.has("request")) rememberOAuthResume(`/oauth/consent?${params.toString()}`);
    void navigate(LOGIN_PATH, { replace: true });
  }, [navigate, params]);
  return null;
}

/** Asks the signed-in user whether an MCP client may act for them, and in which workspace. */
export function ConsentScreen() {
  const [params] = useSearchParams();
  const requestId = params.get("request");
  const error = params.get("error");

  useEffect(() => {
    clearOAuthResume();
  }, []);

  return (
    <AuthLayout>
      {error !== null || requestId === null ? (
        <ConsentProblem code={error !== null && isKnownError(error) ? error : "generic"} />
      ) : (
        <ConsentForm key={requestId} requestId={requestId} />
      )}
    </AuthLayout>
  );
}

function ConsentProblem({ code }: { code: KnownError | "generic" | "expired" }) {
  const t = useT("common");
  const [title, body] =
    code === "expired"
      ? [t("oauthConsent.expired.title"), t("oauthConsent.expired.body")]
      : [
          t("oauthConsent.problem.title"),
          code === "invalid_client"
            ? t("oauthConsent.problem.invalid_client")
            : code === "invalid_redirect_uri"
              ? t("oauthConsent.problem.invalid_redirect_uri")
              : t("oauthConsent.problem.generic"),
        ];
  return (
    <EmptyState icon="warning" title={title} role="alert">
      {body}
    </EmptyState>
  );
}

function ConsentForm({ requestId }: { requestId: string }) {
  const t = useT("common");
  const { resource } = useApiResource(`/oauth/requests/${requestId}`, AuthorizationRequestSchema);
  if (resource.status === "loading") {
    return (
      <p role="status" className="v-muted">
        {t("auth.loading")}
      </p>
    );
  }
  if (resource.status === "error") {
    return <ConsentProblem code={resource.error.code === "not_found" ? "expired" : "generic"} />;
  }
  return <ConsentDecision requestId={requestId} request={resource.data} />;
}

function ConsentDecision({
  requestId,
  request,
}: {
  requestId: string;
  request: AuthorizationRequest;
}) {
  const t = useT("common");
  const api = useApi();
  const errorMessage = useErrorMessage();
  const user = useUser();
  const { workspaces } = useWorkspaces();
  const workspaceFieldId = useId();
  const eligible = workspaces.filter((workspace) => can(workspace.role, "connectGitAndTokens"));
  const [workspaceId, setWorkspaceId] = useState(
    () =>
      (eligible.find((workspace) => workspace.slug === readLastWorkspace()) ?? eligible[0])?.id ??
      "",
  );
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const workspace = eligible.find((candidate) => candidate.id === workspaceId);
  const [approved, setApproved] = useState<McpScope[]>([]);
  const granted = workspace ? effectiveScopes(request.scopes, workspace.role) : [];
  const redirectHost = hostOf(request.redirectUri);
  // A verified client is known by the site serving its metadata; a registered one by its id.
  const clientIdentity = request.verified ? hostOf(request.clientId) : request.clientId;

  async function decide(decision: "allow" | "deny") {
    if (busy) return;
    setBusy(decision);
    setFailure(null);
    try {
      const { redirectTo } =
        decision === "allow"
          ? await api.json("POST", `/oauth/requests/${requestId}/approve`, RedirectSchema, {
              workspaceId,
              ...(approved.length ? { approved } : {}),
            })
          : await api.json("POST", `/oauth/requests/${requestId}/deny`, RedirectSchema);
      consentNavigation.assign(redirectTo);
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(null);
    }
  }

  return (
    <div className="oc">
      <div className="oc-client" aria-hidden="true">
        <span className="oc-client__mark">
          <Icon name="spark" />
        </span>
        <span className="oc-client__link" />
        <Logo variant="mark" size={32} decorative />
      </div>
      <h1 className="v-display">{t("oauthConsent.title", { client: request.clientName })}</h1>
      <p className="v-muted auth-lead">
        {t("oauthConsent.lead", { client: request.clientName, name: user.name })}
      </p>

      <dl className="oc-facts">
        <div>
          <dt>{t("oauthConsent.identity")}</dt>
          <dd className="v-mono">{clientIdentity}</dd>
        </div>
        {request.verified ? null : (
          <div>
            <dt>{t("oauthConsent.name")}</dt>
            <dd className="oc-unverified">
              <span>{request.clientName}</span>
              <Badge tone="warning">{t("oauthConsent.unverified")}</Badge>
            </dd>
          </div>
        )}
        <div>
          <dt>{t("oauthConsent.returnsTo")}</dt>
          <dd className="v-mono">{redirectHost}</dd>
        </div>
      </dl>
      {request.verified ? null : (
        <p className="oc-note" role="note">
          <Icon name="warning" />
          <span>{t("oauthConsent.unverifiedNote", { host: redirectHost })}</span>
        </p>
      )}
      {request.localRedirect ? (
        <p className="oc-note" role="note">
          <Icon name="warning" />
          <span>{t("oauthConsent.local")}</span>
        </p>
      ) : null}

      {eligible.length === 0 ? (
        <p className="oc-note" role="note">
          <Icon name="lock" />
          <span>{t("oauthConsent.noWorkspace")}</span>
        </p>
      ) : (
        <>
          <div className="oc-field">
            <label className="v-label" htmlFor={workspaceFieldId}>
              {t("oauthConsent.workspace")}
            </label>
            <Select
              id={workspaceFieldId}
              value={workspaceId}
              onChange={(event) => {
                setApproved([]);
                setWorkspaceId(event.target.value);
              }}
            >
              {eligible.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="oc-field">
            <span className="v-label" id={`${workspaceFieldId}-scopes`}>
              {t("oauthConsent.scopes")}
            </span>
            {granted.some(requiresOptIn) ? (
              <p className="oc-note" role="note">
                <Icon name="warning" />
                <span>{t("apiTokens.scopeWarning")}</span>
              </p>
            ) : null}
            <ul className="oc-scopes" aria-labelledby={`${workspaceFieldId}-scopes`}>
              {request.scopes.map((scope) => {
                const allowed = granted.includes(scope);
                if (allowed && requiresOptIn(scope))
                  return (
                    <li key={scope}>
                      <Checkbox
                        checked={approved.includes(scope)}
                        onChange={(event) => {
                          setApproved(
                            event.target.checked
                              ? [...approved, scope]
                              : approved.filter((item) => item !== scope),
                          );
                        }}
                      >
                        {t(`apiTokens.scope.${scope}`)}
                      </Checkbox>
                    </li>
                  );
                return (
                  <li key={scope} className={allowed ? undefined : "is-denied"}>
                    <Icon name={allowed ? "check" : "minus"} />
                    <span>{t(`apiTokens.scope.${scope}`)}</span>
                    {allowed ? null : (
                      <span className="oc-scopes__why">{t("oauthConsent.scopeDenied")}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}

      <div role="alert">
        {failure ? (
          <p className="auth-error">
            <Icon name="warning" />
            <span>{failure}</span>
          </p>
        ) : null}
      </div>
      <div className="oc-actions">
        <Button
          className="auth-btn"
          aria-disabled={busy !== null || undefined}
          onClick={() => void decide("deny")}
        >
          {t("oauthConsent.deny")}
        </Button>
        <Button
          variant="primary"
          className="auth-btn"
          disabled={workspace === undefined || granted.length === 0}
          aria-disabled={busy !== null || undefined}
          onClick={() => void decide("allow")}
        >
          <Icon name="check" />
          {t("oauthConsent.allow")}
        </Button>
      </div>
      <p className="v-micro oc-hint">{t("oauthConsent.revokeHint")}</p>
    </div>
  );
}
