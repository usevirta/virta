import { useId, useMemo, useState } from "react";
import { useApi } from "../../app/api-context";
import { useApiResource, type Resource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useLinkedLibraries, type LinkedComponent } from "../../canvas/frame/linked-libraries";
import { useFormat, useT } from "../../i18n/hooks";
import {
  Badge,
  Button,
  cx,
  EmptyState,
  Icon,
  Modal,
  Select,
  Text,
  useToast,
  type BadgeTone,
} from "../../ui";
import { PreviewFrame } from "../components/editor/ComponentPreview";
import { EMPTY_PLAYGROUND, previewCells, previewHtml } from "../components/editor/playground";
import {
  LinkUpdatesSchema,
  linksApi,
  type Library,
  type Link,
  type LibraryVersion,
  type LinkUpdate,
} from "./libraries-api";
import { notifyLinksChanged } from "./LinkedLibrariesLoader";
import type { FrameComponentDefinition } from "@virta/render/components";
import type { ProjectDocAccessor } from "@virta/schema";

const TONES: Record<LinkUpdate["change"], BadgeTone> = {
  added: "success",
  changed: "flow",
  removed: "danger",
};

/** The open project, for the link tab of the libraries manager. */
export type LinkProject = {
  projectId: string;
  /** Shown as "Linked to …"; null when unknown. */
  projectName: string | null;
  project: ProjectDocAccessor | null;
  /** Edit rights on the project: link, unlink, pin and accept. */
  canEdit: boolean;
};

const definitionOf = (component: LinkedComponent): FrameComponentDefinition => ({
  tag: component.tag,
  props: component.props,
  slots: component.slots,
  ...(component.variants === undefined ? {} : { variants: component.variants }),
  encapsulation: component.encapsulation,
  template: component.template,
  css: component.css,
  js: component.js,
});

/**
 * The "Project link" tab of the libraries manager (07 · Global library, M5-12): links the library
 * to the open project at its latest version, shows the version it is pinned at and, when newer
 * versions exist, "Updates available" with the changed components, a before/after preview of each
 * and "Accept" per component or "Accept all". Unlinking asks first when instances are in use.
 */
export function LibraryUpdates({
  library,
  context,
  link,
  versions,
  draftChanges,
  onLinkChange,
}: {
  library: Library;
  context: LinkProject;
  link: Link | null;
  versions: Resource<LibraryVersion[]>;
  /** Unpublished changes of the draft, which the project does not see. */
  draftChanges: number;
  onLinkChange: (link: Link | null) => void;
}) {
  const t = useT("common");
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const api = useApi();
  const links = linksApi(api, context.projectId);
  const pinId = useId();
  const [busy, setBusy] = useState(false);
  const [unlinking, setUnlinking] = useState<{ instances: number | null } | null>(null);
  const project = context.projectName ?? t("libraries.link.thisProject");

  const run = (action: () => Promise<void>) => {
    setBusy(true);
    action()
      .catch((error: unknown) => {
        toast({ message: errorMessage(error), icon: "warning" });
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const changed = (next: Link | null) => {
    onLinkChange(next);
    notifyLinksChanged(context.projectId);
  };

  if (link === null) {
    return (
      <EmptyState
        icon="link"
        title={t("libraries.link.notLinked", { project })}
        action={
          context.canEdit ? (
            <Button
              variant="primary"
              disabled={busy || library.latestVersion === null}
              onClick={() => {
                run(async () => {
                  const created = await links.link(library.id);
                  changed(created);
                  toast({
                    message: t("libraries.link.linkedToast", {
                      name: library.name,
                      version: created.pinned?.number ?? "",
                    }),
                    icon: "link",
                  });
                });
              }}
            >
              {library.latestVersion === null
                ? t("libraries.link.unpublished")
                : t("libraries.link.action", { version: library.latestVersion })}
            </Button>
          ) : null
        }
      >
        {t("libraries.link.body", { name: library.name })}
      </EmptyState>
    );
  }

  const unlink = () => {
    run(async () => {
      await links.unlink(library.id);
      setUnlinking(null);
      changed(null);
      toast({ message: t("libraries.link.unlinkedToast", { name: library.name }), icon: "link" });
    });
  };
  const pinned = link.pinned?.number ?? null;
  return (
    <>
      <div className="cl-card">
        <div className="cl-card__row">
          <div>
            <div className="v-title">{t("libraries.link.linked", { project })}</div>
            <Text variant="micro">{t("libraries.link.note")}</Text>
            {context.canEdit && link.componentPins.length > 0 ? (
              <Text as="div" variant="micro">
                {t("libraries.link.componentPinsNotice")}
              </Text>
            ) : null}
          </div>
          <div className="cl-hstack">
            <label className="v-micro" htmlFor={pinId}>
              {t("libraries.link.pinned")}
            </label>
            <Select
              id={pinId}
              size="sm"
              className="cl-pin"
              value={link.pinned?.id ?? ""}
              disabled={!context.canEdit || busy || versions.status !== "ready"}
              onChange={(event) => {
                const versionId = event.target.value;
                run(async () => {
                  const next = await links.pin(library.id, versionId);
                  changed(next);
                  toast({
                    message: t("libraries.link.pinnedToast", {
                      name: library.name,
                      version: next.pinned?.number ?? "",
                    }),
                    icon: "pin",
                  });
                });
              }}
            >
              {versions.status === "ready" ? (
                versions.data.map((version) => (
                  <option key={version.id} value={version.id}>
                    {`v${version.number}`}
                  </option>
                ))
              ) : (
                <option value={link.pinned?.id ?? ""}>{pinned === null ? "" : `v${pinned}`}</option>
              )}
            </Select>
            {context.canEdit ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  run(async () => {
                    // Counting may fail (a page being written): then the user is asked anyway.
                    const instances = await links.usage(library.id).catch(() => null);
                    if (instances === 0) {
                      await links.unlink(library.id);
                      changed(null);
                      toast({
                        message: t("libraries.link.unlinkedToast", { name: library.name }),
                        icon: "link",
                      });
                    } else {
                      setUnlinking({ instances });
                    }
                  });
                }}
              >
                {t("libraries.link.unlink")}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      {link.updates > 0 ? (
        <Updates
          key={link.pinned?.id ?? ""}
          library={library}
          link={link}
          context={context}
          busy={busy}
          run={run}
          onLinkChange={changed}
        />
      ) : (
        <div className="cl-uptodate">
          <Icon name="check" />
          <span>
            {t("libraries.link.upToDate", { version: pinned ?? "" })}{" "}
            {draftChanges > 0
              ? t("libraries.link.draftPending", { count: draftChanges })
              : t("libraries.link.noNewer")}
          </span>
        </div>
      )}
      {unlinking ? (
        <Modal
          open
          size="sm"
          title={t("libraries.link.unlinkTitle", { name: library.name })}
          onOpenChange={(open) => {
            if (!open) setUnlinking(null);
          }}
          footer={
            <>
              <Button
                onClick={() => {
                  setUnlinking(null);
                }}
              >
                {t("actions.cancel")}
              </Button>
              <Button variant="danger" disabled={busy} onClick={unlink}>
                {t("libraries.link.unlink")}
              </Button>
            </>
          }
        >
          <p>
            {unlinking.instances === null
              ? t("libraries.link.unlinkUncounted")
              : t("libraries.link.unlinkBody", { count: unlinking.instances })}
          </p>
        </Modal>
      ) : null}
    </>
  );
}

/** "Updates available": the changes of the latest version over what the project reads. */
function Updates({
  library,
  link,
  context,
  busy,
  run,
  onLinkChange,
}: {
  library: Library;
  link: Link;
  context: LinkProject;
  busy: boolean;
  run: (action: () => Promise<void>) => void;
  onLinkChange: (link: Link) => void;
}) {
  const t = useT("common");
  const format = useFormat();
  const toast = useToast();
  const api = useApi();
  const links = linksApi(api, context.projectId);
  const { resource, reload } = useApiResource(links.updatesPath(library.id), LinkUpdatesSchema);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  /** Components accepted while the tab is open: still listed, marked done. */
  const [accepted, setAccepted] = useState<readonly LinkUpdate[]>([]);
  if (resource.status === "loading") return <p role="status">{t("libraries.loading")}</p>;
  if (resource.status === "error") {
    return (
      <EmptyState icon="warning" title={t("libraries.updates.unavailable")}>
        <Button onClick={reload}>{t("libraries.retry")}</Button>
      </EmptyState>
    );
  }
  const { latest, versions, changes } = resource.data;
  const pinned = link.pinned?.number ?? null;
  const pending = new Set(changes.map((change) => `${change.kind}:${change.id}`));
  const rows = [
    ...changes.map((change) => ({ change, done: false })),
    ...accepted
      .filter((change) => !pending.has(`${change.kind}:${change.id}`))
      .map((change) => ({ change, done: true })),
  ];
  return (
    <div className="cl-updates">
      <div className="cl-updates__head">
        <span className="cl-updates__ic">
          <Icon name="download" />
        </span>
        <div className="cl-updates__t">
          <b>{t("libraries.updates.title")}</b>
          <span>
            {t("libraries.updates.range", {
              from: pinned === null ? "" : `v${pinned}`,
              to: latest ? `v${latest.number}` : "",
              date: latest
                ? format.date(Date.parse(latest.publishedAt), { dateStyle: "medium" })
                : "",
            })}
          </span>
        </div>
        <span className="v-spacer" />
        <Button
          size="sm"
          onClick={() => {
            toast({
              message: t("libraries.updates.stayed", { version: pinned ?? "" }),
              icon: "info",
            });
          }}
        >
          {t("libraries.updates.stay", { version: pinned ?? "" })}
        </Button>
        {context.canEdit && latest ? (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => {
              run(async () => {
                const next = await links.pin(library.id, latest.id);
                onLinkChange(next);
                toast({
                  message: t("libraries.updates.acceptedAll", { version: latest.number }),
                  icon: "check",
                });
              });
            }}
          >
            {t("libraries.updates.acceptAll", { count: changes.length })}
          </Button>
        ) : null}
      </div>
      {versions.map((version) =>
        version.changelog === "" ? null : (
          <p key={version.id} className="cl-changelog">
            {versions.length > 1 ? <b className="v-mono">{`v${version.number} `}</b> : null}
            {version.changelog}
          </p>
        ),
      )}
      <div className="cl-upl">
        {rows.map(({ change, done }) => {
          const key = `${change.kind}:${change.id}`;
          const previewing = open.has(key) && !done && change.kind === "component";
          return (
            <div key={key} className={cx("cl-upd", done && "is-done")}>
              <div className="cl-upd__row">
                <span className="v-mono cl-tag cl-tag--sm">
                  {change.kind === "component" ? `<${change.tag}>` : change.name}
                </span>
                <Badge tone={TONES[change.change]}>{t(`libraries.change.${change.change}`)}</Badge>
                <span className="cl-upd__note">
                  {change.kind === "component"
                    ? change.name
                    : t(`libraries.tokenType.${change.type}`)}
                </span>
                {done ? (
                  <Badge tone="success">
                    <Icon name="check" size="sm" />
                    {t("libraries.updates.accepted")}
                  </Badge>
                ) : change.kind === "component" ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-expanded={previewing}
                      onClick={() => {
                        setOpen((current) => {
                          const next = new Set(current);
                          if (next.has(key)) next.delete(key);
                          else next.add(key);
                          return next;
                        });
                      }}
                    >
                      {previewing
                        ? t("libraries.updates.hidePreview")
                        : t("libraries.updates.preview")}
                    </Button>
                    {context.canEdit && latest ? (
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          run(async () => {
                            const next = await links.accept(library.id, change.id);
                            setAccepted((current) => [...current, change]);
                            onLinkChange(next);
                            reload();
                            toast({
                              message:
                                next.updates === 0
                                  ? t("libraries.updates.acceptedAll", { version: latest.number })
                                  : t("libraries.updates.acceptedOne", {
                                      tag: change.tag,
                                      version: latest.number,
                                    }),
                              icon: "check",
                            });
                          });
                        }}
                      >
                        {t("libraries.updates.accept")}
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </div>
              {previewing ? (
                <div className="cl-upd__prev">
                  <div>
                    <div className="v-label">
                      {t("libraries.updates.pinnedLabel", { version: pinned ?? "" })}
                    </div>
                    <UpdatePreview project={context.project} component={change.before} />
                  </div>
                  <div>
                    <div className="v-label">{latest ? `v${latest.number}` : ""}</div>
                    <UpdatePreview project={context.project} component={change.after} />
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One side of an update's preview: the master at that version, in every variant combination. */
function UpdatePreview({
  project,
  component,
}: {
  project: ProjectDocAccessor | null;
  component: LinkedComponent | null;
}) {
  const t = useT("common");
  const linked = useLinkedLibraries(project).components;
  // This side's master first: the first definition of a tag is the one used.
  const definitions = useMemo(
    () => (component ? [definitionOf(component), ...linked.map(definitionOf)] : []),
    [component, linked],
  );
  if (project === null || component === null) {
    return (
      <div className="cl-pvs cl-pvs--none">
        <Text variant="micro">{t("libraries.updates.absent")}</Text>
      </div>
    );
  }
  const html = previewHtml(
    component.tag,
    previewCells(component, EMPTY_PLAYGROUND, t("components.editor.preview.defaultCaption")),
  );
  return (
    <div className="cl-pvs">
      <PreviewFrame
        project={project}
        html={html}
        title={t("components.editor.preview.frame", { tag: component.tag })}
        definitions={definitions}
      />
    </div>
  );
}
