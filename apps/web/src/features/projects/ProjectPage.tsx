import { useContext, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { AppLayout } from "../../app/layout/AppLayout";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { openPanel } from "../../shell/panels/registry";
import { Badge, Button, EmptyState, Icon, Text, useToast, type MenuEntry } from "../../ui";
import { useAuth } from "../auth/auth-context";
import { EditorRoute } from "../editor/EditorRoute";
import { LIBRARIES_PANEL } from "../libraries/LibrariesPage";
import { AGENTS_ACCESS_PANEL } from "../settings/ApiTokens";
import { ShareNavigation } from "../share/share-navigation";
import { NameModal } from "../workspaces/NameModal";
import { workspacePath } from "../workspaces/workspace-paths";
import { useWorkspaces } from "../workspaces/workspaces-context";
import { PROJECT_NAME_MAX, ProjectSchema } from "./project-schemas";
import { ProjectThreads } from "./ProjectThreads";
import { ShareDialog } from "./ShareDialog";
import { canManageProject, useProjectActions } from "./use-project-actions";
import "./projects.css";

/**
 * `/p/:projectId`: the editor shell, with rename and archive in its main menu. Loading, errors and
 * archived projects show in the regular app layout.
 */
export function ProjectPage() {
  const { projectId } = useParams();
  const t = useT("common");
  const toast = useToast();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const { workspaces } = useWorkspaces();
  const share = useContext(ShareNavigation);
  const { signOut, state } = useAuth();
  const { resource, reload } = useApiResource(
    projectId ? `/projects/${projectId}` : null,
    ProjectSchema,
    !share && state.status === "authenticated" ? state.user.id : undefined,
  );
  const actions = useProjectActions(reload);

  const [threads, showThreads] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [sharing, setSharing] = useState<{ boardId: string; frameId?: string } | null | false>(
    false,
  );

  if (resource.status === "loading") {
    return (
      <AppLayout>
        <p role="status" className="v-muted proj-status">
          {t("auth.loading")}
        </p>
      </AppLayout>
    );
  }
  if (resource.status === "error") {
    return (
      <AppLayout>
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
      </AppLayout>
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

  if (archived) {
    return (
      <AppLayout>
        <div className="proj-page">
          <header className="proj-page__head">
            <Link
              to={workspace ? workspacePath(workspace.slug) : "/"}
              className="v-btn v-btn--ghost"
            >
              <Icon name="arrowLeft" />
              {workspace ? t("projects.backTo", { name: workspace.name }) : t("projects.back")}
            </Link>
            <h1 className="proj-page__title">
              <Text ellipsis>{project.name}</Text>
            </h1>
            <Badge>{t("projects.archivedBadge")}</Badge>
            <span className="v-spacer" aria-hidden="true" />
            {manage ? (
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
          <EmptyState icon="board" title={t("projects.archivedPage.title")}>
            {t("projects.archivedPage.body")}
          </EmptyState>
        </div>
      </AppLayout>
    );
  }

  const archive = () => report(actions.archive(project));
  const menu: Record<"workspace" | "project" | "account", MenuEntry[]> = {
    workspace: workspace
      ? [
          {
            label: t("shell.menu.allProjects"),
            icon: "home",
            onSelect: leave,
          },
          {
            label: t("shell.menu.members"),
            icon: "users",
            onSelect: () => {
              void navigate(workspacePath(workspace.slug, "members"));
            },
          },
          {
            label: t("libraries.title"),
            icon: "library",
            onSelect: () => {
              openPanel(LIBRARIES_PANEL.id, {
                workspaceId: workspace.id,
                projectName: project.name,
              });
            },
          },
          {
            label: t("apiTokens.title"),
            icon: "key",
            onSelect: () => {
              openPanel(AGENTS_ACCESS_PANEL.id, { workspaceId: workspace.id });
            },
          },
        ]
      : [],
    project: manage
      ? [
          {
            label: t("projects.rename"),
            icon: "type",
            onSelect: () => {
              setRenaming(true);
            },
          },
          {
            label: t("projects.archive"),
            icon: "folder",
            onSelect: archive,
          },
        ]
      : [],
    account: share
      ? []
      : [
          {
            label: t("layout.signOut"),
            icon: "logout",
            onSelect: () => {
              report(signOut());
            },
          },
        ],
  };

  menu.project.push({
    label: t("links.threads"),
    icon: "comment",
    onSelect: () => showThreads(true),
  });
  return (
    <>
      {threads && <ProjectThreads projectId={project.id} onClose={() => showThreads(false)} />}
      <EditorRoute
        project={project}
        onLeave={leave}
        chrome={{
          ...(manage ? { archive } : {}),
          workspace: workspace
            ? { name: workspace.name, href: workspacePath(workspace.slug) }
            : null,
          menu,
          // Guests are not workspace members: the workspace (and sharing) is not theirs to see.
          ...(workspace
            ? {
                onShare: (target) => {
                  setSharing(target);
                },
              }
            : {}),
        }}
      />
      {sharing !== false && workspace ? (
        <ShareDialog
          target={sharing}
          project={project}
          workspace={workspace}
          onClose={() => {
            setSharing(false);
          }}
        />
      ) : null}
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
    </>
  );
}
