import {
  can,
  createComponent,
  newId,
  readComponents,
  type Component,
  type ComponentId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { useId, useRef, useState, type FormEvent } from "react";
import { isApiError } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { initialsOf } from "../../app/layout/initials";
import { useApiResource, type Resource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useProjectDoc } from "../../collab/useProjectDoc";
import { useYValue } from "../../collab/useYValue";
import { useFormat, useT } from "../../i18n/hooks";
import { nameColor } from "../../locks/holder";
import { newComponentTag } from "../../panels/left/components/components-model";
import { useLeftPanel } from "../../panels/left/left-context";
import { definePanel, openPanel, type PanelProps } from "../../shell/panels/registry";
import {
  Avatar,
  Badge,
  Button,
  Dot,
  EmptyState,
  Icon,
  Input,
  Modal,
  Tab,
  TabList,
  Tabs,
  Table,
  Text,
  useToast,
} from "../../ui";
import { NameModal } from "../workspaces/NameModal";
import { useWorkspaces } from "../workspaces/workspaces-context";
import { ChangeRow } from "./ChangeRow";
import { CopyLibraryDialog } from "./CopyLibraryDialog";
import {
  LIBRARY_NAME_MAX,
  LIBRARY_PREFIX_MAX,
  LibraryChangesSchema,
  LibraryListSchema,
  LibraryVersionListSchema,
  LinkListSchema,
  librariesApi,
  linksPath,
  type Library,
  type LibraryChanges,
  type LibraryVersion,
} from "./libraries-api";
import { LIBRARY_COMPONENT_EDITOR } from "./LibraryComponentPage";
import { LIBRARIES_MANAGER, LIBRARY_PAGE } from "./LibraryPage";
import { LibraryUpdates, type LinkProject } from "./LibraryUpdates";
import { notifyLinksChanged } from "./LinkedLibrariesLoader";
import { PublishDialog } from "./PublishDialog";
import "./libraries.css";

export type LibrariesParams = {
  workspaceId?: string;
  libraryId?: string;
  tab?: string;
  /** Name of the project the manager is opened from, for its link tab. */
  projectName?: string;
};

const TABS = ["versions", "components"] as const;
/** Opened from a project, the manager starts on the library's link to it (M5-12). */
const PROJECT_TABS = ["link", ...TABS] as const;
type Tab = (typeof PROJECT_TABS)[number];

const sameJson = <T,>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Variant combinations of a component: the product of its axes, 1 without axes. */
const combinations = (component: Component) =>
  (component.variants ?? []).reduce((total, axis) => total * axis.values.length, 1);

/**
 * The libraries manager (07 · Global library, M5-10): the workspace libraries in a rail, and the
 * selected one with its components. Admins and editors create, rename and delete libraries
 * (delete only while no project links them) and edit the draft's components; viewers browse.
 * Opened from a project, each library also shows its link to it (`LibraryUpdates`, M5-12).
 */
export function LibrariesPage({
  workspaceId,
  initialLibraryId,
  initialTab,
  canCreate,
  linkProject = null,
  close,
}: {
  workspaceId: string;
  initialLibraryId: string | null;
  initialTab?: string | undefined;
  /** Workspace admin or editor. */
  canCreate: boolean;
  /** The project the manager is opened from; null outside a project. */
  linkProject?: LinkProject | null;
  close: () => void;
}) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const libraries = librariesApi(api);
  const { resource, reload, setData } = useApiResource(
    libraries.listPath(workspaceId),
    LibraryListSchema,
  );
  const [selectedId, setSelectedId] = useState(initialLibraryId);
  const tabs: readonly Tab[] = linkProject ? PROJECT_TABS : TABS;
  const [tab, setTab] = useState<Tab>(
    tabs.find((candidate) => candidate === initialTab) ?? tabs[0] ?? "versions",
  );
  const links = useApiResource(
    linkProject ? linksPath(linkProject.projectId) : null,
    LinkListSchema,
  );
  const linkOf = (libraryId: string) =>
    links.resource.status === "ready"
      ? (links.resource.data.find((link) => link.libraryId === libraryId) ?? null)
      : null;
  const [dialog, setDialog] = useState<"create" | "rename" | "delete" | "publish" | "copy" | null>(
    null,
  );
  const list = resource.status === "ready" ? resource.data : [];
  const selected = list.find((library) => library.id === selectedId) ?? list[0] ?? null;
  const changes = useApiResource(
    selected === null ? null : libraries.changesPath(selected.id),
    LibraryChangesSchema,
  );
  const versions = useApiResource(
    selected === null ? null : libraries.versionsPath(selected.id),
    LibraryVersionListSchema,
  );
  const pending = changes.resource.status === "ready" ? changes.resource.data.changes.length : 0;

  if (resource.status === "loading") return <p role="status">{t("libraries.loading")}</p>;
  if (resource.status === "error") {
    return (
      <EmptyState icon="warning" title={t("libraries.unavailable.title")}>
        <Button onClick={reload}>{t("libraries.retry")}</Button>
      </EmptyState>
    );
  }
  const replace = (next: Library) => {
    setData((current) => current.map((library) => (library.id === next.id ? next : library)));
  };

  return (
    <div className="cl-mgr">
      <aside className="cl-rail" aria-label={t("libraries.rail.workspace")}>
        <div className="cl-rail__h">{t("libraries.rail.workspace")}</div>
        {list.map((library) => (
          <button
            key={library.id}
            type="button"
            className={`cl-rail__item${library.id === selected?.id ? " is-active" : ""}`}
            aria-current={library.id === selected?.id ? "true" : undefined}
            onClick={() => {
              setSelectedId(library.id);
            }}
          >
            <span className="cl-rail__ic">
              <Icon name="globe" />
            </span>
            <span className="cl-rail__t">
              <b>{library.name}</b>
              <small>
                {linkProject && linkOf(library.id)
                  ? t("libraries.link.railLinked", {
                      version: linkOf(library.id)?.pinned?.number ?? "",
                    })
                  : library.latestVersion === null
                    ? t("libraries.unpublished")
                    : linkProject
                      ? t("libraries.link.railNotLinked", { version: library.latestVersion })
                      : t("libraries.latest", { version: library.latestVersion })}
              </small>
            </span>
            {(linkOf(library.id)?.updates ?? 0) > 0 ? (
              <Badge tone="warning" count>
                {linkOf(library.id)?.updates}
              </Badge>
            ) : null}
          </button>
        ))}
        {canCreate ? (
          <Button
            size="sm"
            variant="ghost"
            className="cl-rail__new"
            onClick={() => {
              setDialog("create");
            }}
          >
            <Icon name="plus" />
            {t("libraries.create.action")}
          </Button>
        ) : null}
        <Text variant="micro" className="cl-rail__note">
          {t("libraries.rail.note")}
        </Text>
      </aside>
      {selected === null ? (
        <section className="cl-pane cl-pane--empty">
          <EmptyState icon="library" title={t("libraries.empty.title")}>
            {canCreate ? t("libraries.empty.body") : t("libraries.empty.viewer")}
          </EmptyState>
        </section>
      ) : (
        <section className="cl-pane">
          <header className="cl-pane__head">
            <div className="cl-pane__id">
              <span className="cl-rail__ic cl-rail__ic--lg">
                <Icon name="globe" />
              </span>
              <div>
                <Text variant="h2" as="h3">
                  {selected.name}
                </Text>
                <div className="cl-pane__meta">
                  <Badge tone="accent">{t("libraries.badge")}</Badge>
                  <Text variant="micro">
                    {t("libraries.prefix")} <span className="v-mono">{`${selected.prefix}-`}</span>
                  </Text>
                  <Text variant="micro">
                    {t("libraries.latestLabel")}{" "}
                    <span className="v-mono">
                      {selected.latestVersion === null
                        ? t("libraries.none")
                        : `v${selected.latestVersion}`}
                    </span>
                  </Text>
                </div>
              </div>
            </div>
            <div className="cl-pane__actions">
              <Button
                size="sm"
                onClick={() => {
                  close();
                  openPanel(LIBRARY_PAGE, { workspaceId, libraryId: selected.id });
                }}
              >
                <Icon name="page" />
                {t("libraryPage.action")}
              </Button>
              {linkProject?.canEdit && (
                <Button
                  size="sm"
                  disabled={
                    versions.resource.status !== "ready" ||
                    !versions.resource.data.length ||
                    links.resource.status !== "ready"
                  }
                  onClick={() => setDialog("copy")}
                >
                  <Icon name="copy" />
                  {t("libraries.copy.action")}
                </Button>
              )}
              {can(selected.role, "editGlobalLibrary") ? (
                <>
                  <Button
                    size="sm"
                    onClick={() => {
                      setDialog("rename");
                    }}
                  >
                    <Icon name="type" />
                    {t("libraries.rename.action")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setDialog("delete");
                    }}
                  >
                    <Icon name="trash" />
                    {t("libraries.delete.action")}
                  </Button>
                </>
              ) : null}
            </div>
          </header>
          <Tabs
            value={tab}
            onValueChange={(value) => {
              setTab(value as Tab);
            }}
          >
            <TabList className="cl-pane__tabs" aria-label={selected.name}>
              {tabs.map((id) => (
                <Tab key={id} value={id}>
                  {t(`libraries.tabs.${id}`)}
                  {id === "link" && (linkOf(selected.id)?.updates ?? 0) > 0 ? (
                    <Badge tone="warning" count>
                      {linkOf(selected.id)?.updates}
                    </Badge>
                  ) : null}
                  {id === "versions" && pending > 0 ? (
                    <Dot className="cl-draftdot" title={t("libraries.draft.unpublished")} />
                  ) : null}
                </Tab>
              ))}
            </TabList>
          </Tabs>
          <div className="cl-pane__body">
            {tab === "link" && linkProject ? (
              links.resource.status === "ready" ? (
                <LibraryUpdates
                  key={selected.id}
                  library={selected}
                  context={linkProject}
                  link={linkOf(selected.id)}
                  versions={versions.resource}
                  draftChanges={pending}
                  onLinkChange={(next) => {
                    links.setData((current) =>
                      next === null
                        ? current.filter((link) => link.libraryId !== selected.id)
                        : current.some((link) => link.libraryId === selected.id)
                          ? current.map((link) => (link.libraryId === selected.id ? next : link))
                          : [...current, next],
                    );
                    reload();
                  }}
                />
              ) : links.resource.status === "error" ? (
                <EmptyState icon="warning" title={t("libraries.link.unavailable")}>
                  <Button onClick={links.reload}>{t("libraries.retry")}</Button>
                </EmptyState>
              ) : (
                <p role="status">{t("libraries.loading")}</p>
              )
            ) : tab === "versions" ? (
              <LibraryVersions
                library={selected}
                changes={changes.resource}
                versions={versions.resource}
                onRetry={() => {
                  changes.reload();
                  versions.reload();
                }}
                onPublish={() => {
                  setDialog("publish");
                }}
              />
            ) : (
              <LibraryComponents key={selected.id} library={selected} close={close} />
            )}
          </div>
        </section>
      )}
      {dialog === "copy" && linkProject && selected && versions.resource.status === "ready" && (
        <CopyLibraryDialog
          library={selected}
          versions={versions.resource.data}
          projectId={linkProject.projectId}
          link={linkOf(selected.id)}
          prefixes={list.map((lib) => lib.prefix)}
          onClose={() => setDialog(null)}
          onCopied={() => {
            setDialog(null);
            links.reload();
            reload();
            notifyLinksChanged(linkProject.projectId);
            toast({ message: t("libraries.copy.done"), icon: "check" });
          }}
        />
      )}
      {dialog === "create" ? (
        <CreateLibraryModal
          onSubmit={async (input) => {
            const created = await libraries.create(workspaceId, input);
            setData((current) =>
              [...current, created].sort((a, b) => a.name.localeCompare(b.name)),
            );
            setSelectedId(created.id);
            setDialog(null);
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "publish" && selected && changes.resource.status === "ready" ? (
        <PublishDialog
          library={selected}
          changes={changes.resource.data.changes}
          base={changes.resource.data.base}
          onPublished={(version) => {
            replace({ ...selected, latestVersion: version.number });
            versions.setData((current) => [version, ...current]);
            changes.setData(() => ({ base: version.number, changes: [] }));
            // The project's link counts the updates it has not accepted: the new version is one.
            links.reload();
            setDialog(null);
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "rename" && selected ? (
        <NameModal
          title={t("libraries.rename.title")}
          label={t("libraries.fields.name")}
          submitLabel={t("libraries.rename.submit")}
          initialValue={selected.name}
          maxLength={LIBRARY_NAME_MAX}
          onSubmit={async (name) => {
            replace(await libraries.rename(selected.id, name));
            setDialog(null);
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "delete" && selected ? (
        <Modal
          open
          size="sm"
          title={t("libraries.delete.title", { name: selected.name })}
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          footer={
            <>
              <Button
                onClick={() => {
                  setDialog(null);
                }}
              >
                {t("actions.cancel")}
              </Button>
              <Button
                variant="danger"
                disabled={selected.linkedProjects > 0}
                onClick={() => {
                  libraries.remove(selected.id).then(
                    () => {
                      setData((current) => current.filter((entry) => entry.id !== selected.id));
                      setSelectedId(null);
                      setDialog(null);
                    },
                    (error: unknown) => {
                      setDialog(null);
                      toast({
                        message:
                          isApiError(error) && error.code === "conflict"
                            ? t("libraries.delete.linked", { count: selected.linkedProjects })
                            : errorMessage(error),
                        icon: "warning",
                      });
                      reload();
                    },
                  );
                }}
              >
                {t("libraries.delete.submit")}
              </Button>
            </>
          }
        >
          <p>
            {selected.linkedProjects > 0
              ? t("libraries.delete.linked", { count: selected.linkedProjects })
              : t("libraries.delete.body")}
          </p>
        </Modal>
      ) : null}
    </div>
  );
}

/** The draft's pending changes with the publish action, then the published versions. */
function LibraryVersions({
  library,
  changes,
  versions,
  onRetry,
  onPublish,
}: {
  library: Library;
  changes: Resource<LibraryChanges>;
  versions: Resource<LibraryVersion[]>;
  onRetry: () => void;
  onPublish: () => void;
}) {
  const t = useT("common");
  const format = useFormat();
  if (changes.status === "error" || versions.status === "error") {
    return (
      <EmptyState icon="warning" title={t("libraries.versions.unavailable")}>
        <Button onClick={onRetry}>{t("libraries.retry")}</Button>
      </EmptyState>
    );
  }
  if (changes.status === "loading" || versions.status === "loading") {
    return <p role="status">{t("libraries.loading")}</p>;
  }
  const pending = changes.data.changes;
  const canPublish = can(library.role, "editGlobalLibrary");
  return (
    <>
      <div className="cl-card">
        <div className="cl-card__row">
          <div>
            <div className="v-title cl-hstack">
              {t("libraries.draft.title")}
              {pending.length > 0 ? (
                <Badge tone="warning">{t("libraries.draft.unpublished")}</Badge>
              ) : (
                <Badge>{t("libraries.draft.clean")}</Badge>
              )}
            </div>
            <Text variant="micro">{t("libraries.draft.note")}</Text>
          </div>
          {canPublish ? (
            <Button size="sm" variant="primary" disabled={pending.length === 0} onClick={onPublish}>
              {t("libraries.publish.action")}
            </Button>
          ) : null}
        </div>
        {pending.length > 0 ? (
          <div className="cl-draftlist">
            {pending.map((change) => (
              <ChangeRow key={`${change.kind}:${change.id}`} change={change} />
            ))}
          </div>
        ) : null}
      </div>
      <h3 className="v-section__head cl-section-head">{t("libraries.versions.title")}</h3>
      {versions.data.length === 0 ? (
        <Text variant="micro">{t("libraries.versions.none")}</Text>
      ) : (
        <ol className="cl-timeline">
          {versions.data.map((version, index) => (
            <li key={version.id} className="cl-ver">
              <span className={`cl-ver__dot${index === 0 ? " is-latest" : ""}`} />
              <div className="cl-ver__body">
                <div className="cl-hstack">
                  <b className="v-mono">{`v${version.number}`}</b>
                  {index === 0 ? (
                    <Badge tone="accent">{t("libraries.versions.latest")}</Badge>
                  ) : null}
                  <Text variant="micro">
                    {format.date(Date.parse(version.publishedAt), { dateStyle: "medium" })}
                  </Text>
                  <span className="cl-user">
                    <Avatar
                      name={version.publishedBy.name}
                      initials={initialsOf(version.publishedBy.name, "")}
                      color={nameColor(version.publishedBy.name)}
                      size="sm"
                      aria-hidden="true"
                      role="presentation"
                    />
                    <Text variant="micro">{version.publishedBy.name}</Text>
                  </span>
                </div>
                <p className="cl-changelog">
                  {version.changelog === ""
                    ? t("libraries.versions.noChangelog")
                    : version.changelog}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

/** The components of the library draft, live from the library document. */
function LibraryComponents({ library, close }: { library: Library; close: () => void }) {
  const t = useT("common");
  const doc = useProjectDoc(library.docId);
  if (doc.denied || doc.failure !== null || doc.openable === false) {
    return (
      <EmptyState icon="warning" title={t("libraries.unavailable.title")}>
        {t("libraries.unavailable.body")}
      </EmptyState>
    );
  }
  if (!doc.project || doc.openable === null) {
    return <p role="status">{t("libraries.loading")}</p>;
  }
  return <ComponentsTable project={doc.project} library={library} close={close} />;
}

function ComponentsTable({
  project,
  library,
  close,
}: {
  project: ProjectDocAccessor;
  library: Library;
  close: () => void;
}) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const components = useYValue(project.library.y, () => readComponents(project), sameJson) ?? [];
  const [creating, setCreating] = useState(false);
  const canEdit = can(library.role, "editGlobalLibrary");
  const sorted = [...components].sort((a, b) => a.name.localeCompare(b.name));

  const edit = (componentId: ComponentId) => {
    close();
    openPanel(LIBRARY_COMPONENT_EDITOR, { libraryId: library.id, componentId });
  };
  const create = async () => {
    const id: ComponentId = newId<"ComponentId">();
    setCreating(true);
    try {
      await librariesApi(api).createComponent(library.id, id);
      const result = createComponent(
        project,
        {
          id,
          tag: newComponentTag(library.prefix, new Set(components.map((c) => c.tag))),
          name: t("left.components.newName", { count: components.length + 1 }),
          slots: [{ name: "" }],
        },
        {},
        "user",
      );
      if (result.ok) edit(id);
      else toast({ message: t(`components.editor.errors.${result.error}`), icon: "warning" });
    } catch (error) {
      toast({ message: errorMessage(error), icon: "warning" });
    } finally {
      setCreating(false);
    }
  };

  return (
    <>
      <div className="cl-card cl-card__row">
        <div>
          <div className="v-title">{t("libraries.components.title")}</div>
          <Text variant="micro">{t("libraries.components.draftNote")}</Text>
        </div>
        {canEdit ? (
          <Button size="sm" disabled={creating} onClick={() => void create()}>
            <Icon name="plus" />
            {t("left.components.new")}
          </Button>
        ) : null}
      </div>
      {sorted.length === 0 ? (
        <EmptyState icon="component" title={t("libraries.components.empty")} />
      ) : (
        <Table className="cl-table">
          <thead>
            <tr>
              <th>{t("libraries.components.name")}</th>
              <th>{t("libraries.components.tag")}</th>
              <th>{t("libraries.components.variants")}</th>
              <th>
                <span className="v-visually-hidden">{t("libraries.components.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((component) => (
              <tr key={component.id}>
                <td>{component.name}</td>
                <td className="v-mono">{component.tag}</td>
                <td>
                  {combinations(component) > 1 ? (
                    combinations(component)
                  ) : (
                    <span className="v-faint">{t("libraries.components.noVariants")}</span>
                  )}
                </td>
                <td className="cl-t-end">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      edit(component.id);
                    }}
                  >
                    {canEdit ? t("libraries.components.edit") : t("libraries.components.open")}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}

/** Name and tag prefix of a new library; a prefix in use shows next to the field. */
function CreateLibraryModal({
  onSubmit,
  onClose,
}: {
  onSubmit: (input: { name: string; prefix: string }) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT("common");
  const errorMessage = useErrorMessage();
  const formId = useId();
  const nameId = useId();
  const prefixId = useId();
  const errorId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (!name.trim() || !prefix.trim()) {
      setError(t("libraries.create.required"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit({ name: name.trim(), prefix: prefix.trim() });
    } catch (failure) {
      setError(
        isApiError(failure) && failure.code === "conflict"
          ? t("libraries.create.prefixTaken")
          : isApiError(failure) && failure.code === "validation"
            ? t("libraries.create.prefixInvalid")
            : errorMessage(failure),
      );
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="sm"
      initialFocus={nameRef}
      title={t("libraries.create.title")}
      description={t("libraries.create.description")}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose}>{t("actions.cancel")}</Button>
          <Button type="submit" form={formId} variant="primary" aria-disabled={saving || undefined}>
            {t("libraries.create.submit")}
          </Button>
        </>
      }
    >
      <form id={formId} className="cl-form" onSubmit={(event) => void submit(event)} noValidate>
        <label className="v-label" htmlFor={nameId}>
          {t("libraries.fields.name")}
        </label>
        <Input
          ref={nameRef}
          id={nameId}
          value={name}
          maxLength={LIBRARY_NAME_MAX}
          autoComplete="off"
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <label className="v-label" htmlFor={prefixId}>
          {t("libraries.fields.prefix")}
        </label>
        <Input
          id={prefixId}
          className="v-mono"
          value={prefix}
          maxLength={LIBRARY_PREFIX_MAX}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : `${prefixId}-hint`}
          onChange={(event) => {
            setPrefix(event.target.value.toLowerCase());
          }}
        />
        <Text variant="micro" id={`${prefixId}-hint`}>
          {t("libraries.create.prefixHint", { example: `${prefix.trim() || "acme"}-button` })}
        </Text>
        <div id={errorId} role="alert">
          {error ? (
            <p className="cl-form__error">
              <Icon name="warning" />
              <span>{error}</span>
            </p>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}

function LibrariesPanel({ params, close }: PanelProps<LibrariesParams>) {
  const t = useT("common");
  const { workspaces } = useWorkspaces();
  const panel = useLeftPanel();
  const workspace = workspaces.find((candidate) => candidate.id === params?.workspaceId);
  if (!workspace) {
    return (
      <EmptyState icon="library" title={t("libraries.unavailable.title")}>
        {t("libraries.unavailable.body")}
      </EmptyState>
    );
  }
  return (
    <LibrariesPage
      workspaceId={workspace.id}
      initialLibraryId={params?.libraryId ?? null}
      initialTab={params?.tab}
      canCreate={can(workspace.role, "editGlobalLibrary")}
      linkProject={
        panel
          ? {
              projectId: panel.pageOps.projectId,
              projectName: params?.projectName ?? null,
              project: panel.project,
              canEdit: !panel.readOnly && can(panel.pageOps.role, "editProject"),
            }
          : null
      }
      close={close}
    />
  );
}

export const LIBRARIES_PANEL = definePanel<LibrariesParams>({
  id: LIBRARIES_MANAGER,
  titleKey: "libraries.title",
  icon: "library",
  placement: "modal",
  size: "xl",
  component: LibrariesPanel,
});
