import { locate, detach } from "@virta/render/html-ops";
import { readDeclarations } from "@virta/render/managed-css";
import {
  can,
  componentSourceDoc,
  componentSourceDocId,
  componentSourceToJSON,
  createComponentSourceDoc,
  forkComponent,
  forkTag,
  newId,
  readComponents,
  replaceInstanceTag,
  unforkComponent,
  validateComponentTag,
  type ComponentId,
} from "@virta/schema";
import { readBreakpointSettings } from "@virta/schema/ops";
import { useContext, useMemo, useState } from "react";
import { useApi } from "../../app/api-context";
import { useErrorMessage } from "../../app/use-error-message";
import { ProjectDocIdContext, useComponentSource, usePageSource } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { masterSource } from "../../editor/visual/apply";
import { instanceExpander } from "../../editor/visual/instance-model";
import { useT } from "../../i18n/hooks";
import { LockIndicator } from "../../locks/LockIndicator";
import { usePageLock } from "../../locks/usePageLock";
import { useLeftPanel } from "../../panels/left/left-context";
import { openPanel } from "../../shell/panels/registry";
import { Button, cx, Icon, Input, Modal, Text, useToast, type IconName } from "../../ui";
import { componentsApi } from "./components-api";
import { COMPONENT_EDITOR, type ComponentEditorParams } from "./editor/ComponentEditor";
import {
  instanceEdits,
  prettyHtml,
  useInstanceEditRequest,
  type InstanceEditMode,
  type InstanceEditRequest,
} from "./instance-edit";
import { useInstanceCount } from "./useInstanceCount";
import "./instance-edit.css";

/** Longest markup shown in a before/after block. */
const MAX_SHOWN = 600;

/** Ids tying the new tag field to its error message. */
const NEW_TAG_ID = "ie-new-tag";
const NEW_TAG_ERROR_ID = "ie-new-tag-error";

const MODES: readonly { mode: InstanceEditMode; icon: IconName }[] = [
  { mode: "apply", icon: "component" },
  { mode: "new", icon: "duplicate" },
  { mode: "detach", icon: "detach" },
];

const clip = (text: string) => (text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text);

/** The outer markup of the element carrying `vid` in `html`; empty when it is not there. */
function markupOf(html: string, vid: string): string {
  try {
    const element = locate(html).elements.get(vid);
    return element ? html.slice(element.start, element.end) : "";
  } catch {
    return "";
  }
}

/** Declarations as CSS lines (`padding: 8px;`). */
const cssLines = (decls: Readonly<Record<string, string>>) =>
  Object.entries(decls)
    .map(([property, value]) => `${property}: ${value};`)
    .join("\n");

/** A big number and what it counts (mock `.cl-stat`). */
function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="ie-stat">
      <b className="v-num">{value}</b>
      <span>{label}</span>
    </div>
  );
}

/**
 * Edit from instance (07, mock `component.instanceEdit`): a change made inside an instance, or
 * the Detach button, asks where it goes. "Apply to component" writes it into the master (under
 * the master's lock, showing how many instances it reaches); "Create new component" duplicates
 * the master under a new tag with the change and moves only this instance to it; "Detach"
 * replaces the instance with its expanded HTML and writes the change there. Until a choice is
 * confirmed nothing is written; Cancel drops the change.
 */
export function InstanceEditDialog() {
  const request = useInstanceEditRequest();
  if (request === null) return null;
  return (
    <InstanceEditModal
      key={`${request.instance.hostVid}:${request.instance.templateVid ?? ""}:${request.mode}`}
      request={request}
    />
  );
}

function InstanceEditModal({ request }: { request: InstanceEditRequest }) {
  const t = useT("common");
  const toast = useToast();
  const api = useApi();
  const errorMessage = useErrorMessage();
  const panel = useLeftPanel();
  const projectDocId = useContext(ProjectDocIdContext);
  const { instance, element, edit } = request;
  const { component } = instance;
  const project = panel?.project ?? null;
  const projectId = panel?.pageOps.projectId ?? "";
  const canEdit = panel !== null && !panel.readOnly && can(panel.pageOps.role, "editProject");
  const [mode, setMode] = useState<InstanceEditMode>(edit === null ? request.mode : "apply");
  const [busy, setBusy] = useState(false);
  const [tag, setTag] = useState(() => (project ? forkTag(project, component.tag) : ""));
  const masterDocId =
    projectDocId === null ? null : componentSourceDocId(projectDocId, component.id);
  const { source: master } = useComponentSource(masterDocId);
  const { source: page } = usePageSource(element.sourceDocId);
  // Live texts: a peer's change to the master or the page while the dialog is open shows up in
  // the preview, and "Create new component" copies the master as it is when confirmed.
  const template = useYValue(master?.text("template") ?? null, () => master?.get("template") ?? "");
  const css = useYValue(master?.text("css") ?? null, () => master?.get("css") ?? "");
  const js = useYValue(master?.text("js") ?? null, () => master?.get("js") ?? "");
  const html = useYValue(page?.text("html") ?? null, () => page?.get("html") ?? "") ?? "";
  const [id, setId] = useState<ComponentId>(() => newId<"ComponentId">());
  const masterLock = usePageLock(masterDocId, canEdit && mode === "apply" && edit !== null);
  const count = useInstanceCount(projectId, component.id, component.tag);
  const others = count === null ? null : Math.max(count - 1, 0);
  const library = t("components.editor.projectLibrary");
  const part = instance.templateVid;

  /** The master's sources, or null until its subdocument is open. */
  const sources = useMemo(
    () =>
      master === null || template === undefined || css === undefined || js === undefined
        ? null
        : { template, css, js },
    [master, template, css, js],
  );

  /** The change applied to a copy of the master: what the master writes for the element. */
  const preview = useMemo(() => {
    if (edit === null || part === null || sources === null) return null;
    const settings = project ? readBreakpointSettings(project) : null;
    const breakpointId = element.breakpoint?.breakpoint.id ?? null;
    const scratch = componentSourceDoc(createComponentSourceDoc(sources, "system"));
    const describe = (template: string, css: string) => {
      let decls: string;
      try {
        decls =
          settings && breakpointId !== null
            ? cssLines(readDeclarations(css, part, breakpointId, settings))
            : "";
      } catch {
        decls = "";
      }
      return { markup: clip(markupOf(template, part)), decls };
    };
    const before = describe(sources.template, sources.css);
    const result = element.applyIn(masterSource(scratch), part, edit, true);
    if (result.status !== "applied" && result.status !== "unchanged") return null;
    const after = describe(scratch.get("template"), scratch.get("css"));
    const markup = before.markup !== after.markup;
    return {
      before: [markup ? before.markup : "", before.decls].filter(Boolean).join("\n\n"),
      after: [markup ? after.markup : "", after.decls].filter(Boolean).join("\n\n"),
      source: componentSourceToJSON(scratch.doc),
    };
  }, [edit, part, sources, project, element]);

  /** The instance once detached, for the Expanded HTML block. */
  const expanded = useMemo(() => {
    if (mode !== "detach") return "";
    try {
      const result = detach(html, instance.hostVid, instanceExpander(instance.definitions));
      return markupOf(result.html, instance.hostVid);
    } catch {
      return "";
    }
  }, [mode, html, instance]);
  const shownExpanded = clip(prettyHtml(expanded));

  const tagError = useMemo(() => {
    if (!project) return null;
    const prefix = project.library.get("prefix");
    const error = validateComponentTag(
      tag,
      typeof prefix === "string" ? prefix : "",
      readComponents(project).map((entry) => entry.tag),
    );
    return error === null
      ? null
      : t(`components.editor.errors.${error}`, {
          prefix: typeof prefix === "string" ? prefix : "",
        });
  }, [project, tag, t]);

  const close = () => {
    instanceEdits.close();
  };

  const selectAfter = (vid: string) => {
    let tagName: string;
    try {
      tagName = locate(page?.get("html") ?? "").elements.get(vid)?.tagName ?? "";
    } catch {
      tagName = "";
    }
    element.selectElement({ vid, tag: tagName });
  };

  const applyToMaster = () => {
    if (edit === null || part === null || master === null) return;
    const result = element.applyIn(masterSource(master), part, edit, masterLock.canWriteNow());
    if (result.status === "locked") {
      toast({ message: t("design.apply.locked"), icon: "lock" });
      return;
    }
    if (result.status === "rejected") {
      toast({ message: t("design.apply.failed"), icon: "warning" });
      return;
    }
    close();
    toast({
      message: t("components.instanceEdit.done.apply", { count: count ?? 1 }),
      icon: "check",
    });
  };

  const fail = (message = t("design.apply.failed")) => {
    toast({ message, icon: "warning" });
  };

  /**
   * Creates the copy, then moves the instance to it. Everything that can be checked is checked
   * before the API call; when the instance cannot move after the copy was written, the copy is
   * taken back so a retry neither finds its tag taken nor leaves a duplicate.
   */
  const createNew = async () => {
    if (!project || sources === null) return;
    if (edit !== null && preview === null) return fail();
    if (!element.lock.canWriteNow()) return fail(t("design.apply.locked"));
    if (replaceInstanceTag(page?.get("html") ?? "", instance.hostVid, tag) === null) return fail();
    setBusy(true);
    try {
      await componentsApi(api).create(projectId, id, preview?.source ?? sources);
      // A new id for the next try: the source written for this one may hold an older copy.
      setId(newId<"ComponentId">());
      const forked = forkComponent(project, component.id, { id, tag }, {}, "user");
      if (!forked.ok) return fail(t(`components.editor.errors.${forked.error}`));
      const swapped = element.applyTo(instance.hostVid, { type: "retag", tag });
      if (swapped.status !== "applied") {
        unforkComponent(project, id, "user");
        return fail(swapped.status === "locked" ? t("design.apply.locked") : undefined);
      }
      close();
      toast({
        message: t("components.instanceEdit.done.new", { tag }),
        icon: "component",
        action: {
          label: t("components.instanceEdit.done.openEditor"),
          onClick: () => {
            openPanel(COMPONENT_EDITOR, { componentId: id } satisfies ComponentEditorParams);
          },
        },
      });
    } catch (error) {
      fail(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  /** Detaches the instance and writes the held edit to its element, in one undo step. */
  const detachInstance = () => {
    const result = element.applyTo(instance.hostVid, {
      type: "detach",
      definitions: instance.definitions,
      ...(edit !== null && part !== null && { follow: { templateVid: part, edit } }),
    });
    if (result.status === "locked") return fail(t("design.apply.locked"));
    if (result.status !== "applied") return fail();
    close();
    const { followed } = result;
    if (followed && !followed.applied) fail(t("components.instanceEdit.done.dropped"));
    else toast({ message: t("design.component.detached"), icon: "detach" });
    selectAfter(followed?.vid ?? instance.hostVid);
  };

  const confirm = () => {
    if (mode === "apply") applyToMaster();
    else if (mode === "new") void createNew();
    else detachInstance();
  };

  // Apply writes only the master, under its own lock; the other choices write the page.
  const disabled =
    busy ||
    !canEdit ||
    (mode === "apply"
      ? edit === null || !masterLock.canWrite
      : !element.lock.canWrite || (mode === "new" && (tagError !== null || sources === null)));

  const [leadBefore, leadAfter] = t(
    edit === null ? "components.instanceEdit.leadDetach" : "components.instanceEdit.lead",
    { tag: "\u0000" },
  ).split("\u0000");

  return (
    <Modal
      open
      size="lg"
      title={t("components.instanceEdit.title")}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <Button onClick={close}>{t("actions.cancel")}</Button>
          <Button variant="primary" disabled={disabled} onClick={confirm}>
            {mode === "new"
              ? t("components.instanceEdit.confirm.new", { tag })
              : t(`components.instanceEdit.confirm.${mode}`)}
          </Button>
        </>
      }
    >
      <p className="ie-lead">
        {leadBefore}
        <code className="ie-tag v-mono">{`<${component.tag}>`}</code>
        {leadAfter}
      </p>
      <div
        className="ie-choices"
        role="radiogroup"
        aria-label={t("components.instanceEdit.choices")}
      >
        {MODES.map((choice) => {
          const off = choice.mode === "apply" && edit === null;
          return (
            <button
              key={choice.mode}
              type="button"
              role="radio"
              aria-checked={mode === choice.mode}
              disabled={off}
              className={cx("ie-choice", mode === choice.mode && "is-active")}
              onClick={() => {
                setMode(choice.mode);
              }}
            >
              <span className="ie-choice__art">
                <Icon name={choice.icon} />
              </span>
              <span className="ie-choice__t">
                {t(`components.instanceEdit.${choice.mode}.title`)}
              </span>
              <span className="ie-choice__d">
                {off
                  ? t("components.instanceEdit.apply.noChange")
                  : t(`components.instanceEdit.${choice.mode}.body`)}
              </span>
            </button>
          );
        })}
      </div>
      <div className="ie-impact">
        {mode === "apply" ? (
          <>
            <div className="ie-impact__stats">
              <Stat
                value={count === null ? "–" : String(count)}
                label={t("components.instanceEdit.stats.updates", { count: count ?? 0 })}
              />
              <Stat
                value="0"
                label={t("components.instanceEdit.stats.otherProjects", { count: 0 })}
              />
            </div>
            {masterLock.lockedBy ? (
              <p className="ie-note" role="status">
                <LockIndicator holder={masterLock.lockedBy} variant="badge" />
                <span>
                  {t("components.instanceEdit.masterLocked", { name: masterLock.lockedBy.name })}
                </span>
              </p>
            ) : !masterLock.canWrite && canEdit && edit !== null ? (
              <Text variant="micro" role="status" className="ie-note">
                {t("components.instanceEdit.masterWaiting")}
              </Text>
            ) : null}
            {preview ? (
              <div className="ie-diff">
                <div>
                  <div className="v-label">{t("components.instanceEdit.before")}</div>
                  <pre className="v-mono ie-diff__before">{preview.before || "—"}</pre>
                </div>
                <div>
                  <div className="v-label">{t("components.instanceEdit.after")}</div>
                  <pre className="v-mono ie-diff__after">{preview.after || "—"}</pre>
                </div>
              </div>
            ) : null}
          </>
        ) : mode === "new" ? (
          <>
            <div className="v-prop ie-newtag">
              <label htmlFor={NEW_TAG_ID}>{t("components.instanceEdit.newTag")}</label>
              <div>
                <Input
                  id={NEW_TAG_ID}
                  className="v-mono"
                  spellCheck={false}
                  value={tag}
                  aria-invalid={tagError !== null}
                  aria-describedby={tagError === null ? undefined : NEW_TAG_ERROR_ID}
                  onChange={(event) => {
                    setTag(event.currentTarget.value.trim());
                  }}
                />
                {tagError === null ? null : (
                  <p id={NEW_TAG_ERROR_ID} className="ie-err" role="alert">
                    {tagError}
                  </p>
                )}
              </div>
            </div>
            <div className="ie-impact__stats">
              <Stat value="1" label={t("components.instanceEdit.stats.swapped")} />
              <Stat
                value={others === null ? "–" : String(others)}
                label={t("components.instanceEdit.stats.keep", {
                  count: others ?? 0,
                  tag: component.tag,
                })}
              />
              <Stat value="+1" label={t("components.instanceEdit.stats.added", { library })} />
            </div>
            <div className="v-label">{t("components.instanceEdit.becomes")}</div>
            <pre className="v-mono ie-diff__after ie-code">
              {`<${tag}${instance.attributes
                .filter((attr) => attr.name !== "data-vid")
                .map((attr) =>
                  attr.value === "" ? ` ${attr.name}` : ` ${attr.name}="${attr.value}"`,
                )
                .join("")}>`}
            </pre>
          </>
        ) : (
          <>
            <div className="ie-impact__stats">
              <Stat value="1" label={t("components.instanceEdit.stats.replaced")} />
              <Stat
                value={others === null ? "–" : String(others)}
                label={t("components.instanceEdit.stats.untouched", { count: others ?? 0 })}
              />
            </div>
            <div className="v-label">{t("components.instanceEdit.expanded")}</div>
            <pre className="v-mono ie-code ie-code--plain">{shownExpanded}</pre>
          </>
        )}
      </div>
    </Modal>
  );
}
