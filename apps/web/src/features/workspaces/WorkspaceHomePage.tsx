import { can } from "@virta/schema";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Outlet, useNavigate, useParams } from "react-router";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, EmptyState, Icon, Search, Segmented, Text, useToast } from "../../ui";
import {
  PROJECT_NAME_MAX,
  ProjectListSchema,
  projectPath,
  type Project,
} from "../projects/project-schemas";
import { ProjectCard } from "../projects/ProjectCard";
import { useProjectActions } from "../projects/use-project-actions";
import { writeLastWorkspace } from "./last-workspace";
import { NameModal } from "./NameModal";
import { workspacePath } from "./workspace-paths";
import { WORKSPACE_NAME_MAX } from "./workspace-schemas";
import { useWorkspaces } from "./workspaces-context";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import "../projects/projects.css";
import "./workspaces.css";

/** What the home page shares with its nested routes. */
export type HomeOutletContext = {
  membersButton: RefObject<HTMLButtonElement | null>;
  settingsButton: RefObject<HTMLButtonElement | null>;
};

type Filter = "active" | "archived";
type Dialog =
  | { kind: "none" }
  | { kind: "newProject" }
  | { kind: "newWorkspace" }
  | { kind: "rename"; project: Project };

/** Workspace home: header with the switcher, the project list and the members dialog (nested route). */
export function WorkspaceHomePage() {
  const { slug } = useParams();
  const { workspaces } = useWorkspaces();
  const workspace = workspaces.find((candidate) => candidate.slug === slug);
  const t = useT("common");

  if (!workspace) {
    return (
      <EmptyState icon="folder" title={t("workspaces.notFound.title")} action={<BackHome />}>
        {t("workspaces.notFound.body")}
      </EmptyState>
    );
  }
  return <WorkspaceHome key={workspace.id} workspaceId={workspace.id} />;
}

function BackHome() {
  const t = useT("common");
  const navigate = useNavigate();
  return (
    <Button
      variant="primary"
      onClick={() => {
        void navigate("/");
      }}
    >
      {t("workspaces.notFound.action")}
    </Button>
  );
}

function WorkspaceHome({ workspaceId }: { workspaceId: string }) {
  const { workspaces, create: createWorkspace } = useWorkspaces();
  const workspace = workspaces.find((candidate) => candidate.id === workspaceId);
  const t = useT("common");
  const navigate = useNavigate();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [filter, setFilter] = useState<Filter>("active");
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<Dialog>({ kind: "none" });
  const membersButton = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);

  const path = `/workspaces/${workspaceId}/projects?archived=${filter === "archived"}`;
  const { resource, reload } = useApiResource(path, ProjectListSchema);
  const actions = useProjectActions(reload);

  const slug = workspace?.slug;
  useEffect(() => {
    if (slug) writeLastWorkspace(slug);
  }, [slug]);

  const projects = resource.status === "ready" ? resource.data : [];
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? projects.filter((project) => project.name.toLowerCase().includes(needle))
    : projects;

  function closeDialog() {
    setDialog({ kind: "none" });
  }

  if (!workspace) return null;
  const canCreate = can(workspace.role, "createProject");

  function report(promise: Promise<unknown>) {
    promise.catch((error: unknown) => {
      toast({ message: errorMessage(error), icon: "error" });
    });
  }

  return (
    <div className="ws-home">
      <header className="ws-home__head">
        <WorkspaceSwitcher
          current={workspace}
          workspaces={workspaces}
          onSelect={(next) => {
            void navigate(workspacePath(next.slug));
          }}
          onCreate={() => {
            setDialog({ kind: "newWorkspace" });
          }}
        />
        <span className="v-spacer" aria-hidden="true" />
        <Button
          ref={membersButton}
          onClick={() => {
            void navigate(workspacePath(workspace.slug, "members"));
          }}
        >
          <Icon name="users" />
          {t("workspaces.members.open")}
        </Button>
        {can(workspace.role, "manageMembers") ? (
          <Button
            ref={settingsButton}
            onClick={() => {
              void navigate(workspacePath(workspace.slug, "settings"));
            }}
          >
            <Icon name="settings" />
            {t("workspaces.settings.open")}
          </Button>
        ) : null}
        {canCreate ? (
          <Button
            variant="primary"
            onClick={() => {
              setDialog({ kind: "newProject" });
            }}
          >
            <Icon name="plus" />
            {t("projects.new")}
          </Button>
        ) : null}
      </header>

      <div className="ws-tools">
        <Search
          label={t("projects.search")}
          placeholder={t("projects.search")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <Segmented<Filter>
          aria-label={t("projects.filter.label")}
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: "active", label: t("projects.filter.active") },
            { value: "archived", label: t("projects.filter.archived") },
          ]}
        />
      </div>

      <section aria-labelledby="ws-projects-title">
        <h2 id="ws-projects-title" className="ws-section-title">
          <Text>{filter === "archived" ? t("projects.archivedTitle") : t("projects.title")}</Text>
          {resource.status === "ready" ? (
            <span className="v-faint v-num ws-section-count">{visible.length}</span>
          ) : null}
        </h2>
        {filter === "archived" ? (
          <p className="v-muted ws-section-note">{t("projects.archivedNote")}</p>
        ) : null}

        {resource.status === "loading" ? (
          <p role="status" className="v-muted">
            {t("auth.loading")}
          </p>
        ) : null}
        {resource.status === "error" ? (
          <EmptyState
            icon="cloudOff"
            title={t("projects.loadFailed")}
            role="alert"
            action={<Button onClick={reload}>{t("auth.unavailable.retry")}</Button>}
          >
            {errorMessage(resource.error)}
          </EmptyState>
        ) : null}
        {resource.status === "ready" && visible.length === 0 ? (
          <EmptyState
            icon={query ? "search" : "folder"}
            title={
              query
                ? t("projects.noMatch.title")
                : filter === "archived"
                  ? t("projects.emptyArchived.title")
                  : t("projects.empty.title")
            }
            action={
              !query && filter === "active" && canCreate ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    setDialog({ kind: "newProject" });
                  }}
                >
                  <Icon name="plus" />
                  {t("projects.new")}
                </Button>
              ) : undefined
            }
          >
            {query
              ? t("projects.noMatch.body")
              : filter === "archived"
                ? t("projects.emptyArchived.body")
                : t("projects.empty.body")}
          </EmptyState>
        ) : null}
        {resource.status === "ready" && visible.length > 0 ? (
          <ul className="proj-grid" aria-labelledby="ws-projects-title">
            {visible.map((project) => (
              <li key={project.id}>
                <ProjectCard
                  project={project}
                  onRename={(target) => {
                    setDialog({ kind: "rename", project: target });
                  }}
                  onArchive={(target) => {
                    report(actions.archive(target));
                  }}
                  onUnarchive={(target) => {
                    report(actions.unarchive(target));
                  }}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {dialog.kind === "newProject" ? (
        <NameModal
          title={t("projects.create.title")}
          label={t("projects.create.label")}
          placeholder={t("projects.create.placeholder")}
          submitLabel={t("projects.create.submit")}
          maxLength={PROJECT_NAME_MAX}
          onClose={closeDialog}
          onSubmit={async (name) => {
            const created = await actions.create(workspaceId, name);
            closeDialog();
            toast({
              message: t("projects.created.toast", { name: created.name }),
              icon: "checkCircle",
              action: {
                label: t("actions.open"),
                onClick: () => {
                  void navigate(projectPath(created.id));
                },
              },
            });
          }}
        />
      ) : null}
      {dialog.kind === "rename" ? (
        <NameModal
          title={t("projects.rename")}
          label={t("projects.create.label")}
          submitLabel={t("actions.save")}
          initialValue={dialog.project.name}
          maxLength={PROJECT_NAME_MAX}
          onClose={closeDialog}
          onSubmit={async (name) => {
            await actions.rename(dialog.project, name);
            closeDialog();
          }}
        />
      ) : null}
      {dialog.kind === "newWorkspace" ? (
        <NameModal
          title={t("workspaces.create.title")}
          description={t("workspaces.create.lead")}
          label={t("workspaces.create.label")}
          placeholder={t("workspaces.create.placeholder")}
          submitLabel={t("workspaces.create.submit")}
          maxLength={WORKSPACE_NAME_MAX}
          onClose={closeDialog}
          onSubmit={async (name) => {
            const created = await createWorkspace(name);
            void navigate(workspacePath(created.slug));
          }}
        />
      ) : null}
      <Outlet context={{ membersButton, settingsButton } satisfies HomeOutletContext} />
    </div>
  );
}
