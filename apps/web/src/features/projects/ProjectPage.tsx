import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Badge, Button, EmptyState, Icon, Text, useToast } from "../../ui";
import { EditorRoute } from "../editor/EditorRoute";
import { NameModal } from "../workspaces/NameModal";
import { workspacePath } from "../workspaces/workspace-paths";
import { useWorkspaces } from "../workspaces/workspaces-context";
import { PROJECT_NAME_MAX, ProjectSchema } from "./project-schemas";
import { canManageProject, useProjectActions } from "./use-project-actions";
import "./projects.css";

/** `/p/:projectId`: project header with rename and archive; the editor opens below the header. */
export function ProjectPage() {
  const { projectId } = useParams();
  const t = useT("common");
  const toast = useToast();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const { workspaces } = useWorkspaces();
  const { resource, reload } = useApiResource(
    projectId ? `/projects/${projectId}` : null,
    ProjectSchema,
  );
  const actions = useProjectActions(reload);
  const [renaming, setRenaming] = useState(false);

  if (resource.status === "loading") {
    return (
      <p role="status" className="v-muted proj-status">
        {t("auth.loading")}
      </p>
    );
  }
  if (resource.status === "error") {
    return (
      <EmptyState
        icon="folder"
        title={t("projects.unavailable.title")}
        role="alert"
        action={
          <Button
            variant="primary"
            onClick={() => {
              void navigate("/");
            }}
          >
            {t("workspaces.notFound.action")}
          </Button>
        }
      >
        {errorMessage(resource.error)}
      </EmptyState>
    );
  }

  const project = resource.data;
  const workspace = workspaces.find((candidate) => candidate.id === project.workspaceId);
  const archived = project.archivedAt !== null;
  const leave = () => {
    void navigate(workspace ? workspacePath(workspace.slug) : "/");
  };
  const manage = canManageProject(project);

  function report(promise: Promise<unknown>) {
    promise.catch((error: unknown) => {
      toast({ message: errorMessage(error), icon: "error" });
    });
  }

  return (
    <div className="proj-page">
      <header className="proj-page__head">
        <Link to={workspace ? workspacePath(workspace.slug) : "/"} className="v-btn v-btn--ghost">
          <Icon name="arrowLeft" />
          {workspace ? t("projects.backTo", { name: workspace.name }) : t("projects.back")}
        </Link>
        <h1 className="proj-page__title">
          <Text ellipsis>{project.name}</Text>
        </h1>
        {archived ? <Badge>{t("projects.archivedBadge")}</Badge> : null}
        <span className="v-spacer" aria-hidden="true" />
        {manage && !archived ? (
          <>
            <Button
              onClick={() => {
                setRenaming(true);
              }}
            >
              <Icon name="type" />
              {t("projects.rename")}
            </Button>
            <Button
              onClick={() => {
                report(actions.archive(project));
              }}
            >
              <Icon name="folder" />
              {t("projects.archive")}
            </Button>
          </>
        ) : null}
        {manage && archived ? (
          <Button
            onClick={() => {
              report(actions.unarchive(project));
            }}
          >
            <Icon name="replay" />
            {t("projects.restore")}
          </Button>
        ) : null}
      </header>
      {archived ? (
        <EmptyState icon="board" title={t("projects.archivedPage.title")}>
          {t("projects.archivedPage.body")}
        </EmptyState>
      ) : (
        <EditorRoute project={project} onLeave={leave} />
      )}
      {renaming ? (
        <NameModal
          title={t("projects.rename")}
          label={t("projects.create.label")}
          submitLabel={t("actions.save")}
          initialValue={project.name}
          maxLength={PROJECT_NAME_MAX}
          onClose={() => {
            setRenaming(false);
          }}
          onSubmit={async (name) => {
            await actions.rename(project, name);
            setRenaming(false);
          }}
        />
      ) : null}
    </div>
  );
}
