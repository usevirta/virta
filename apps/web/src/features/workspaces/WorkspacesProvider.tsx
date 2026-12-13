import { useMemo, type ReactNode } from "react";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, EmptyState } from "../../ui";
import { useAuth } from "../auth/auth-context";
import "./workspaces.css";
import { WorkspaceListSchema, WorkspaceSchema } from "./workspace-schemas";
import { WorkspacesContext, type WorkspacesContextValue } from "./workspaces-context";

/** Loads the workspaces of the signed-in user once and shows a status screen until they are known. */
export function WorkspacesProvider({ children }: { children: ReactNode }) {
  const t = useT("common");
  const message = useErrorMessage();
  const api = useApi();
  const { state } = useAuth();
  const { resource, reload, setData } = useApiResource(
    "/workspaces",
    WorkspaceListSchema,
    state.status === "authenticated" ? state.user.id : undefined,
  );

  const workspaces = resource.status === "ready" ? resource.data : null;
  const value = useMemo<WorkspacesContextValue | null>(() => {
    if (!workspaces) return null;
    return {
      workspaces,
      reload,
      async create(name) {
        const created = await api.json("POST", "/workspaces", WorkspaceSchema, { name });
        setData((current) => [...current, { ...created, memberCount: 1 }]);
        return created;
      },
      async rename({ id }, name) {
        const updated = await api.json("PATCH", `/workspaces/${id}`, WorkspaceSchema, { name });
        setData((current) =>
          current.map((item) => (item.id === id ? { ...item, ...updated } : item)),
        );
        return updated;
      },
    };
  }, [workspaces, api, setData, reload]);

  if (resource.status === "loading") {
    return (
      <div className="ws-status" role="status">
        {t("auth.loading")}
      </div>
    );
  }
  if (resource.status === "error" || !value) {
    return (
      <div className="ws-status">
        <EmptyState
          icon="cloudOff"
          title={t("workspaces.loadFailed")}
          role="alert"
          action={
            <Button variant="primary" onClick={reload}>
              {t("auth.unavailable.retry")}
            </Button>
          }
        >
          {resource.status === "error" ? message(resource.error) : null}
        </EmptyState>
      </div>
    );
  }
  return <WorkspacesContext.Provider value={value}>{children}</WorkspacesContext.Provider>;
}
