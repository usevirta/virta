import { useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { useT } from "../../i18n/hooks";
import { Button, EmptyState, Icon } from "../../ui";
import { useUser } from "../auth/auth-context";
import { readOAuthResume } from "../oauth/oauth-resume";
import { readLastWorkspace } from "./last-workspace";
import { NameModal } from "./NameModal";
import { workspacePath } from "./workspace-paths";
import { WORKSPACE_NAME_MAX } from "./workspace-schemas";
import { useWorkspaces } from "./workspaces-context";
import "./workspaces.css";

/**
 * `/`: opens the workspace used last (or the first one). A user without any workspace is
 * invited to create one.
 */
export function RootRedirect() {
  const { workspaces, create } = useWorkspaces();
  const t = useT("common");
  const user = useUser();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);

  // An MCP client authorization interrupted by signing in continues first.
  const resume = readOAuthResume();
  if (resume) return <Navigate to={resume} replace />;

  const target =
    workspaces.find((workspace) => workspace.slug === readLastWorkspace()) ?? workspaces[0];
  if (target) return <Navigate to={workspacePath(target.slug)} replace />;

  return (
    <>
      <EmptyState
        icon="home"
        title={t("home.title", { name: user.name })}
        action={
          <Button
            variant="primary"
            onClick={() => {
              setCreating(true);
            }}
          >
            <Icon name="plus" />
            {t("workspaces.create.action")}
          </Button>
        }
      >
        {t("workspaces.empty.body")}
      </EmptyState>
      {creating ? (
        <NameModal
          title={t("workspaces.create.title")}
          description={t("workspaces.create.lead")}
          label={t("workspaces.create.label")}
          placeholder={t("workspaces.create.placeholder")}
          submitLabel={t("workspaces.create.submit")}
          maxLength={WORKSPACE_NAME_MAX}
          onClose={() => {
            setCreating(false);
          }}
          onSubmit={async (name) => {
            const created = await create(name);
            void navigate(workspacePath(created.slug), { replace: true });
          }}
        />
      ) : null}
    </>
  );
}
