import { can } from "@virta/schema";
import {
  useLayoutEffect,
  useSyncExternalStore,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Link, Outlet, useNavigate, useParams } from "react-router";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { formatRelativeTime } from "../../i18n/format";
import { useLocale, useT } from "../../i18n/hooks";
import { OverlayPanel } from "../../shell/panels/PanelHost";
import { openPanel } from "../../shell/panels/registry";
import { activateShell, createShellStore } from "../../shell/shell-store";
import { useUiPrefs } from "../../shell/ui-prefs";
import { Button, EmptyState, Icon, Search, Select, Table, Segmented, useToast } from "../../ui";
import { LIBRARIES_PANEL } from "../libraries/LibrariesPage";
import {
  PROJECT_NAME_MAX,
  ProjectListSchema,
  StarSchema,
  type HomeProject,
  projectPath,
  type Project,
} from "../projects/project-schemas";
import { ProjectCard, ProjectCover } from "../projects/ProjectCard";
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

const projectTitleId = "ws-projects-title";
type Filter = "active" | "mine" | "starred" | "archived";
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

  const api = useApi();
  const { locale } = useLocale();
  const { prefs, update } = useUiPrefs();
  const sort = prefs.projectSort ?? "edited";
  const view = prefs.projectView ?? "grid";
  const [store] = useState(createShellStore);
  useLayoutEffect(() => activateShell(store), [store]);
  const { panels } = useSyncExternalStore(store.subscribe, store.getState);

  const path = `/workspaces/${workspaceId}/projects`;
  const active = useApiResource(path + "?archived=false", ProjectListSchema);
  const archived = useApiResource(path + "?archived=true", ProjectListSchema);
  const { resource, reload, setData } = filter === "archived" ? archived : active;
  const actions = useProjectActions(() => {
    active.reload();
    archived.reload();
  });
  async function toggleStar(project: HomeProject) {
    try {
      const { starred } = await api.json("PATCH", `/projects/${project.id}/star`, StarSchema, {
        starred: !project.starred,
      });
      setData((rows) => rows.map((row) => (row.id === project.id ? { ...row, starred } : row)));
    } catch (error) {
      toast({ message: errorMessage(error), icon: "error" });
    }
  }

  const slug = workspace?.slug;
  useEffect(() => {
    if (slug) writeLastWorkspace(slug);
  }, [slug]);

  const projects = resource.status === "ready" ? resource.data : [];
  const needle = query.trim().toLowerCase();
  const all = active.resource.status === "ready" ? active.resource.data : [];
  const visible = projects
    .filter(
      (p) =>
        (filter !== "mine" || p.mine) &&
        (filter !== "starred" || p.starred) &&
        p.name.toLowerCase().includes(needle),
    )
    .sort((a, b) =>
      sort === "name"
        ? a.name.localeCompare(b.name, locale)
        : sort === "created"
          ? Date.parse(b.createdAt) - Date.parse(a.createdAt)
          : Date.parse(b.editedAt ?? b.createdAt) - Date.parse(a.editedAt ?? a.createdAt),
    );
  const recent =
    filter === "active" && !needle
      ? all
          .filter((p) => p.lastOpenedAt)
          .sort((a, b) => (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? ""))
          .slice(0, 4)
      : [];
  const cards = visible.map((project) => {
    const card = (
      <ProjectCard
        key={project.id}
        project={project}
        list={view === "list"}
        onStar={toggleStar}
        onRename={(target) => setDialog({ kind: "rename", project: target })}
        onArchive={(target) => report(actions.archive(target))}
        onUnarchive={(target) => report(actions.unarchive(target))}
      />
    );
    return view === "list" ? card : <li key={project.id}>{card}</li>;
  });

  function closeDialog() {
    setDialog({ kind: "none" });
  }

  if (!workspace) return null;
  const openSettings = can(workspace.role, "manageMembers")
    ? () => void navigate(workspacePath(workspace.slug, "settings"))
    : null;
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
          onRename={openSettings}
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
        <Button onClick={() => openPanel(LIBRARIES_PANEL.id, { workspaceId })}>
          <Icon name="library" />
          {t("libraries.title")}
        </Button>
        {openSettings ? (
          <Button ref={settingsButton} onClick={openSettings}>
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
            { value: "active", label: t("projects.filter.active"), count: all.length },
            {
              value: "mine",
              label: t("projects.filter.mine"),
              count: all.filter((p) => p.mine).length,
            },
            {
              value: "starred",
              label: t("projects.filter.starred"),
              count: all.filter((p) => p.starred).length,
            },
            {
              value: "archived",
              label: t("projects.filter.archived"),
              count: archived.resource.status === "ready" ? archived.resource.data.length : 0,
            },
          ]}
        />
        <span className="v-spacer" aria-hidden="true" />
        <Select
          aria-label={t("projects.sort")}
          value={sort}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "name" || value === "created" || value === "edited")
              update({ projectSort: value });
          }}
        >
          {Object.entries({
            edited: t("projects.lastEdited"),
            name: t("projects.name"),
            created: t("projects.createdSort"),
          }).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <Segmented<"grid" | "list">
          aria-label={t("projects.view")}
          value={view}
          onValueChange={(projectView) => update({ projectView })}
          options={[
            { value: "grid", icon: "layoutGrid", iconOnly: true, label: t("projects.grid") },
            { value: "list", icon: "layoutRow", iconOnly: true, label: t("projects.list") },
          ]}
        />
      </div>
      {recent.length > 0 && (
        <section className="ws-recent" aria-labelledby="recent-title">
          <h2 className="ws-section-title" id="recent-title">
            {t("projects.recent")}
          </h2>
          <div className="ws-recent__items">
            {recent.map((p) => (
              <Link className="ws-recent__item" key={p.id} to={projectPath(p.id)}>
                <ProjectCover project={p} />
                <span>
                  <b className="v-ellipsis">{p.name}</b>
                  {formatRelativeTime(p.lastOpenedAt ?? p.createdAt, locale)}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
      <section aria-labelledby={projectTitleId}>
        <h2 id={projectTitleId} className="ws-section-title">
          {filter === "mine"
            ? t("projects.mine")
            : filter === "starred"
              ? t("projects.filter.starred")
              : filter === "archived"
                ? t("projects.archivedTitle")
                : t("projects.title")}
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
              needle ? (
                <Button size="sm" onClick={() => setQuery("")}>
                  {t("projects.clearSearch")}
                </Button>
              ) : filter !== "archived" && canCreate ? (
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
          view === "grid" ? (
            <ul className="proj-grid" aria-labelledby={projectTitleId}>
              {cards}
            </ul>
          ) : (
            <div className="proj-table">
              <Table aria-labelledby={projectTitleId}>
                <thead>
                  <tr>
                    <th>{t("projects.name")}</th>
                    <th>{t("projects.people")}</th>
                    <th>{t("projects.edited")}</th>
                    <th>{t("projects.frames")}</th>
                    <th aria-label={t("projects.actions")} />
                  </tr>
                </thead>
                <tbody>{cards}</tbody>
              </Table>
            </div>
          )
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
            setFilter("active");
            setQuery("");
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
      {panels.map((entry) => (
        <OverlayPanel key={entry.instance} entry={entry} mode={prefs.mode} />
      ))}
      <Outlet context={{ membersButton, settingsButton } satisfies HomeOutletContext} />
    </div>
  );
}
