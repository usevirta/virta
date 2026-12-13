import { useEffect, useMemo, useState } from "react";
import { Route, Routes, useLocation } from "react-router";
import { z } from "zod";
import { createApiClient, isApiError } from "../../app/api-client";
import { ApiProvider, useApi } from "../../app/api-context";
import { useErrorMessage } from "../../app/use-error-message";
import { createCollabConnection, resolveCollabUrl } from "../../collab/provider";
import { CollabContext } from "../../collab/useProjectDoc";
import { useT } from "../../i18n/hooks";
import { Button, Field } from "../../ui";
import { AuthContext } from "../auth/auth-context";
import { UserSchema } from "../auth/auth-schemas";
import { AuthLayout } from "../auth/AuthLayout";
import { ProjectPage } from "../projects/ProjectPage";
import { prototypePath } from "../prototype/prototype-link";
import { PrototypeRoute } from "../prototype/PrototypeRoute";
import { WorkspacesContext } from "../workspaces/workspaces-context";
import { ShareNavigation } from "./share-navigation";

const BOARD_ROUTE = "p/:projectId";
const VIEWER_ROUTE = BOARD_ROUTE + "/proto/:boardId";
const scopedWorkspaces = {
  workspaces: [],
  rename: () => Promise.reject(new Error("Share access only")),
  create: () => Promise.reject(new Error("Share access only")),
};

const Ready = z.object({
  status: z.literal("ready"),
  session: z.string(),
  expiresAt: z.string().nullable(),
  userId: z.uuid(),
  name: z.string(),
  projectId: z.uuid(),
  boardId: z.string().nullable(),
  frameId: z.string().nullable(),
});
const Result = z.discriminatedUnion("status", [
  Ready,
  z.object({
    status: z.literal("challenge"),
    password: z.boolean(),
    signIn: z.boolean(),
    needName: z.boolean(),
  }),
]);

export function ShareLinkGate() {
  const token = useLocation().hash.slice(1);
  return <Gate key={token} token={token} />;
}
function Gate({ token }: { token: string }) {
  const api = useApi();
  const t = useT("common");
  const message = useErrorMessage();
  const [result, setResult] = useState<z.infer<typeof Result>>();
  const [error, fail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api.json("POST", "/share-links/open", Result, { token }).then(
      (data) => {
        if (live) setResult(data);
      },
      (error: unknown) => {
        if (live)
          fail(
            isApiError(error) && error.status === 429
              ? t("links.locked", { seconds: error.retryAfterSeconds ?? 60 })
              : t("links.unavailable"),
          );
      },
    );
    return () => {
      live = false;
    };
  }, [api, token, t]);
  async function submit() {
    setBusy(true);
    fail("");
    try {
      setResult(
        await api.json("POST", "/share-links/open", Result, {
          token,
          password,
          name: name.trim() || undefined,
        }),
      );
    } catch (e) {
      fail(
        isApiError(e) && e.status === 429
          ? t("links.locked", { seconds: e.retryAfterSeconds ?? 600 })
          : message(e),
      );
    } finally {
      setBusy(false);
    }
  }
  if (result?.status === "ready") return <SharedProject grant={result} />;
  return (
    <AuthLayout>
      <h1>{t("links.open")}</h1>
      {!result && !error && <p role="status">{t("auth.loading")}</p>}
      {result && (
        <form
          className="auth-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {result.signIn ? (
            <>
              <p>{t("links.signIn")}</p>
              <a href="/login" target="_blank" rel="noopener noreferrer">
                {t("links.login")}
              </a>
            </>
          ) : (
            <>
              {result.needName && (
                <Field
                  aria-label={t("links.name")}
                  placeholder={t("links.name")}
                  required
                  maxLength={64}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
              {result.password && (
                <Field
                  aria-label={t("links.password")}
                  placeholder={t("links.password")}
                  required
                  maxLength={128}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </>
          )}
          <Button type="submit" variant="primary" disabled={busy}>
            {t("links.open")}
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="auth-error">
          {error}
        </p>
      )}
    </AuthLayout>
  );
}

function sharedClient(
  baseUrl: string,
  session: string,
  expire: (value: boolean) => void,
  touch: (value: number) => void,
) {
  return createApiClient({
    baseUrl,
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("x-virta-share", session);
      const response = await fetch(url, {
        ...init,
        headers,
        credentials: "omit",
        redirect: "error",
      });
      if (response.status === 401) expire(true);
      if (response.ok) touch(Date.now());
      return response;
    },
  });
}

// Keep credentials in memory, local to this tab and independent of the regular account session.
function SharedProject({ grant }: { grant: z.infer<typeof Ready> }) {
  const api = useApi();
  const t = useT("common");
  const [expired, setExpired] = useState(false);
  const [lastUse, touch] = useState(Date.now);
  const client = useMemo(
    () => sharedClient(api.url("/"), grant.session, setExpired, touch),
    [api, grant],
  );
  const collab = useMemo(
    () => ({
      connect: (id: string) => {
        const connection = createCollabConnection(
          resolveCollabUrl(import.meta.env, window.location),
          id,
          {
            token: grant.session,
          },
        );
        connection.subscribe(() => {
          if (connection.getSnapshot().denied) setExpired(true);
        });
        return connection;
      },
    }),
    [grant],
  );
  useEffect(() => {
    if (expired) return;
    const deadline = grant.expiresAt ? Date.parse(grant.expiresAt) : Infinity;
    let pending = false;
    function check() {
      if (Date.now() >= Math.min(deadline, lastUse + 3600000)) {
        setExpired(true);
        return false;
      }
      return true;
    }
    // Reading the canvas can be entirely local. Only renew on interaction, never on a timer.
    function activity() {
      if (!check() || pending || Date.now() - lastUse < 300000) return;
      pending = true;
      void client
        .send("GET", "/projects/" + grant.projectId)
        .catch(() => {
          // The client handles an expired session. A transient failure can retry on activity.
        })
        .finally(() => {
          pending = false;
        });
    }
    const timer = window.setInterval(check, 10000);
    window.addEventListener("pointerdown", activity);
    window.addEventListener("keydown", activity);
    window.addEventListener("wheel", activity);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", activity);
      window.removeEventListener("keydown", activity);
      window.removeEventListener("wheel", activity);
    };
  }, [client, grant, expired, lastUse]);
  const user = UserSchema.parse({
    id: grant.userId,
    name: grant.name,
    email: "",
    locale: null,
    avatarAssetId: null,
  });
  const [path, changeView] = useState(() =>
    grant.boardId
      ? prototypePath(grant.projectId, grant.boardId, { frameId: grant.frameId ?? "" })
      : "/p/" + grant.projectId,
  );
  if (expired)
    return (
      <AuthLayout>
        <p role="alert">{t("links.sessionExpired")}</p>
        <Button variant="primary" onClick={() => window.location.reload()}>
          {t("links.open")}
        </Button>
      </AuthLayout>
    );
  const location = "/s" + path;
  return (
    <ApiProvider client={client}>
      <CollabContext value={collab}>
        <AuthContext
          value={{
            state: { status: "authenticated", user },
            reload: () => window.location.reload(),
            signOut: () => {
              window.location.assign("/");
              return Promise.resolve();
            },
          }}
        >
          <WorkspacesContext value={scopedWorkspaces}>
            <ShareNavigation value={changeView}>
              <Routes location={location}>
                <Route path={BOARD_ROUTE} element={<ProjectPage />} />
                <Route path={VIEWER_ROUTE} element={<PrototypeRoute />} />
              </Routes>
            </ShareNavigation>
          </WorkspacesContext>
        </AuthContext>
      </CollabContext>
    </ApiProvider>
  );
}
