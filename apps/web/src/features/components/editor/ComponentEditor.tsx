import {
  can,
  ComponentId,
  componentSourceDocId,
  readComponent,
  readComponents,
  renameComponent,
  setComponentEncapsulation,
  updateComponentMeta,
  validateComponentTag,
  type Component,
  type ComponentSourceField,
  type ProjectDocAccessor,
} from "@virta/schema";
import { lazy, Suspense, useContext, useState } from "react";
import { useApi } from "../../../app/api-context";
import { ProjectDocIdContext, useComponentSource } from "../../../collab/usePageSource";
import { useYValue } from "../../../collab/useYValue";
import { useComponentCatalog } from "../../../editor/code/useComponentCatalog";
import { useT } from "../../../i18n/hooks";
import { LockBanner } from "../../../locks/LockBanner";
import { usePageLock, usePageLockHolder } from "../../../locks/usePageLock";
import { useLeftPanel } from "../../../panels/left/left-context";
import { useDraft } from "../../../panels/right/design/use-draft";
import { definePanel, type PanelProps } from "../../../shell/panels/registry";
import {
  Badge,
  Button,
  Chip,
  EmptyState,
  Icon,
  Input,
  Modal,
  Prop,
  Section,
  Segmented,
  Tab,
  TabList,
  Tabs,
  Text,
  Textarea,
  useToast,
} from "../../../ui";
import { useTailwindCss } from "../../tailwind/useTailwindCss";
import { componentsApi } from "../components-api";
import { useInstanceCount } from "../useInstanceCount";
import { ComponentPreviewSection } from "./ComponentPreview";
import { PropsEditor } from "./PropsEditor";
import { SlotsEditor } from "./SlotsEditor";
import { useComponentEdit } from "./use-component-edit";
import { VariantsEditor } from "./VariantsEditor";
import type { CodeEditorLabels } from "../../../editor/code/CodeEditor";
import "./component-editor.css";

const CodeEditor = lazy(() =>
  import("../../../editor/code/CodeEditor").then((m) => ({ default: m.CodeEditor })),
);

export const COMPONENT_EDITOR = "component.editor";

export type ComponentEditorParams = { componentId?: string };

const SOURCE_TABS: readonly {
  id: ComponentSourceField;
  language: "html" | "css" | "javascript";
}[] = [
  { id: "template", language: "html" },
  { id: "css", language: "css" },
  { id: "js", language: "javascript" },
];

const TAG_ERROR_ID = "ce-tag-error";

const sameJson = <T,>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

type EditorProps = {
  project: ProjectDocAccessor;
  componentId: ComponentId;
  /**
   * API id of the project (instance counts); null for a component of a workspace library draft,
   * which no project uses until it is published and accepted.
   */
  projectId: string | null;
  /** Name of the workspace library the component belongs to; absent for the project library. */
  libraryName?: string;
  /** `docs.id` of the project root document, which the component source id derives from. */
  projectDocId: string;
  /** The user may edit the project (role); edits also need the component lock. */
  canEdit: boolean;
};

/**
 * The component editor page (07 · Component, M5-05) for a master of the project library. Opening
 * it asks for the component lock: its holder edits the identity, the rendering, the template, css
 * and js (Monaco bound to the component source subdocument; the template gets vids like page
 * html, so the elements it expands to can be selected in instances), the variant axes, props and
 * slots, live; everyone else sees them read-only. The preview renders the component with the real
 * engine for every variant combination, with a playground for the axes and props.
 */
export function ComponentEditor({
  project,
  componentId,
  projectId,
  projectDocId,
  canEdit,
  libraryName,
}: EditorProps) {
  const t = useT("common");
  const component =
    useYValue(project.library.y, () => readComponent(project, componentId), sameJson) ?? null;
  const sourceDocId = componentSourceDocId(projectDocId, componentId);
  const lock = usePageLock(sourceDocId, canEdit && component !== null);
  const watchedHolder = usePageLockHolder(canEdit ? null : sourceDocId);
  const editable = canEdit && lock.canWrite;
  const instances = useInstanceCount(projectId, componentId, component?.tag ?? null);

  if (component === null) {
    return (
      <EmptyState icon="component" title={t("components.editor.missing.title")}>
        {t("components.editor.missing.body")}
      </EmptyState>
    );
  }
  const readOnlyNote = !canEdit
    ? t("components.editor.readOnly.role")
    : lock.lockedBy === null && !lock.canWrite
      ? t("components.editor.readOnly.waiting")
      : null;
  return (
    <div className="ce">
      <div className="ce-bar">
        <Chip className="ce-tag v-mono">{`<${component.tag}>`}</Chip>
        <Text variant="title">{component.name}</Text>
        {libraryName === undefined ? (
          <Badge>
            <Icon name="folder" size="sm" />
            {t("components.editor.projectLibrary")}
          </Badge>
        ) : (
          <Badge tone="accent">
            <Icon name="globe" size="sm" />
            {libraryName}
          </Badge>
        )}
        {instances === null ? null : (
          <Text variant="micro">{t("components.editor.instances", { count: instances })}</Text>
        )}
        <span className="ce-spacer" />
        {readOnlyNote ? (
          <Text variant="micro" role="status">
            {readOnlyNote}
          </Text>
        ) : null}
      </div>
      <LockBanner
        key={sourceDocId}
        kind="component"
        holder={lock.lockedBy ?? watchedHolder}
        objectId={canEdit ? sourceDocId : null}
        pageName={component.name}
      />
      <div className="ce-grid">
        <div className="ce-col ce-col--l">
          <IdentitySection
            project={project}
            component={component}
            editable={editable}
            canWriteNow={lock.canWriteNow}
            projectId={projectId}
            libraryName={libraryName}
          />
          <SourceSection
            project={project}
            sourceDocId={sourceDocId}
            name={component.name}
            readOnly={!editable}
            readOnlyMessage={
              lock.lockedBy
                ? t("components.editor.readOnly.locked", { name: lock.lockedBy.name })
                : (readOnlyNote ?? t("code.readOnly.waiting"))
            }
          />
        </div>
        <div className="ce-col ce-col--r">
          <ComponentPreviewSection project={project} component={component} />
          <VariantsEditor project={project} component={component} editable={editable} />
          <PropsEditor project={project} component={component} editable={editable} />
          <SlotsEditor project={project} component={component} editable={editable} />
        </div>
      </div>
    </div>
  );
}

type IdentityProps = {
  project: ProjectDocAccessor;
  component: Component;
  editable: boolean;
  canWriteNow: () => boolean;
  projectId: string | null;
  libraryName?: string;
};

function IdentitySection({
  project,
  component,
  editable,
  canWriteNow,
  projectId,
  libraryName,
}: IdentityProps) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const edit = useComponentEdit();
  const projectDocId = useContext(ProjectDocIdContext) ?? "";
  const prefix = component.copiedPrefix ?? project.library.get("prefix") ?? "";
  const [tagError, setTagError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ tag: string; instances: number } | null>(null);

  const writeTag = async (tag: string) => {
    if (!canWriteNow()) return;
    const result = await renameComponent(
      project,
      component.id,
      tag,
      { projectDocId, readSource: () => Promise.resolve(null), confirmed: true },
      "user",
    );
    setTagError(result.ok ? null : t(`components.editor.errors.${result.error}`));
  };
  const rename = async (next: string) => {
    const tag = next.trim();
    const others = readComponents(project)
      .filter((other) => other.id !== component.id)
      .map((other) => other.tag);
    const invalid = validateComponentTag(tag, prefix, others);
    if (invalid) {
      setTagError(t(`components.editor.errors.${invalid}`, { prefix }));
      return;
    }
    setTagError(null);
    let instances = 0;
    try {
      if (projectId !== null)
        instances = await componentsApi(api).instances(projectId, component.id);
    } catch {
      toast({ message: t("components.editor.countFailed"), icon: "warning" });
      return;
    }
    if (!canWriteNow()) return;
    if (instances > 0) setConfirming({ tag, instances });
    else await writeTag(tag);
  };

  const tag = useDraft(component.tag, (next) => void rename(next), !editable);
  const name = useDraft(
    component.name,
    (next) => {
      if (next.trim() !== "")
        edit(updateComponentMeta(project, component.id, { name: next.trim() }, "user"));
    },
    !editable,
  );
  const category = useDraft(
    component.category ?? "",
    (next) =>
      edit(
        updateComponentMeta(
          project,
          component.id,
          { category: next.trim() === "" ? null : next.trim() },
          "user",
        ),
      ),
    !editable,
  );
  const description = useDraft(
    component.description ?? "",
    (next) =>
      edit(
        updateComponentMeta(
          project,
          component.id,
          { description: next.trim() === "" ? null : next },
          "user",
        ),
      ),
    !editable,
  );

  return (
    <Section title={t("components.editor.identity.title")}>
      <Prop label={t("components.editor.identity.tag")} htmlFor="ce-tag">
        <div>
          <Input
            id="ce-tag"
            size="sm"
            className="v-mono"
            spellCheck={false}
            aria-invalid={tagError !== null}
            aria-describedby={tagError ? TAG_ERROR_ID : undefined}
            {...tag}
          />
          {tagError ? (
            <p id={TAG_ERROR_ID} className="ce-err" role="alert">
              {tagError}
            </p>
          ) : null}
        </div>
      </Prop>
      <Prop label={t("components.editor.identity.name")} htmlFor="ce-name">
        <Input id="ce-name" size="sm" {...name} />
      </Prop>
      <Prop label={t("components.editor.identity.category")} htmlFor="ce-category">
        <Input id="ce-category" size="sm" {...category} />
      </Prop>
      <Prop
        label={t("components.editor.identity.description")}
        htmlFor="ce-description"
        className="ce-prop--top"
      >
        <Textarea id="ce-description" rows={2} {...description} />
      </Prop>
      <Prop label={t("components.editor.identity.library")}>
        <span className="ce-muted">
          {libraryName ?? t("components.editor.projectLibrary")}{" "}
          <span className="ce-faint">{t("components.editor.identity.prefix", { prefix })}</span>
        </span>
      </Prop>
      <Prop label={t("components.editor.identity.rendering")}>
        <Segmented
          aria-label={t("components.editor.identity.rendering")}
          value={component.encapsulation}
          disabled={!editable}
          options={[
            { value: "light", label: t("components.editor.identity.light") },
            { value: "shadow", label: t("components.editor.identity.shadow") },
          ]}
          onValueChange={(value) => {
            edit(setComponentEncapsulation(project, component.id, value, "user"));
          }}
        />
      </Prop>
      <Text variant="micro" className="ce-hint">
        {component.encapsulation === "light"
          ? t("components.editor.identity.lightHint")
          : t("components.editor.identity.shadowHint")}
      </Text>
      {editable && confirming ? (
        <Modal
          open
          size="sm"
          title={t("components.editor.renameTitle")}
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
          footer={
            <>
              <Button
                onClick={() => {
                  setConfirming(null);
                }}
              >
                {t("actions.cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const next = confirming.tag;
                  setConfirming(null);
                  void writeTag(next);
                }}
              >
                {t("components.editor.renameConfirm")}
              </Button>
            </>
          }
        >
          <p>
            {t("components.editor.renameBody", {
              count: confirming.instances,
              from: component.tag,
              to: confirming.tag,
            })}
          </p>
        </Modal>
      ) : null}
    </Section>
  );
}

type SourceProps = {
  project: ProjectDocAccessor;
  sourceDocId: string;
  name: string;
  readOnly: boolean;
  readOnlyMessage: string;
};

/** Template, CSS and JS of the master, each a Monaco editor bound to its source text. */
function SourceSection({ project, sourceDocId, name, readOnly, readOnlyMessage }: SourceProps) {
  const t = useT("common");
  const { utilities } = useTailwindCss(project);
  const components = useComponentCatalog(project);
  const { source, awareness } = useComponentSource(sourceDocId);
  const [tab, setTab] = useState<ComponentSourceField>("template");
  const current = SOURCE_TABS.find((entry) => entry.id === tab) ?? SOURCE_TABS[0]!;
  const tabLabel = t(`components.editor.source.${tab}`);
  const labels: CodeEditorLabels = {
    editor: t("components.editor.source.editor", { tab: tabLabel, name }),
    readOnly: readOnlyMessage,
    undo: t("code.undo"),
    redo: t("code.redo"),
    format: t("code.format"),
  };
  return (
    <Section title={t("components.editor.source.title")} className="ce-code">
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value as ComponentSourceField);
        }}
      >
        <TabList aria-label={t("components.editor.source.title")}>
          {SOURCE_TABS.map((entry) => (
            <Tab key={entry.id} value={entry.id}>
              {t(`components.editor.source.${entry.id}`)}
            </Tab>
          ))}
        </TabList>
      </Tabs>
      <div className="ce-code__area">
        {source === null ? null : (
          <Suspense
            fallback={
              <p role="status" className="ce-muted">
                {t("code.loading")}
              </p>
            }
          >
            <CodeEditor
              key={`${sourceDocId}:${tab}`}
              text={source.text(tab)}
              components={components}
              utilities={utilities}
              language={current.language}
              readOnly={readOnly}
              normalizeVids={tab === "template"}
              labels={labels}
              awareness={awareness}
              presence={null}
            />
          </Suspense>
        )}
      </div>
    </Section>
  );
}

function ComponentEditorPanel({ params }: PanelProps<ComponentEditorParams>) {
  const t = useT("common");
  const panel = useLeftPanel();
  const projectDocId = useContext(ProjectDocIdContext);
  const id = ComponentId.safeParse(params?.componentId);
  if (!panel || projectDocId === null || !id.success) {
    return (
      <EmptyState icon="component" title={t("components.editor.missing.title")}>
        {t("components.editor.missing.body")}
      </EmptyState>
    );
  }
  return (
    <ComponentEditor
      project={panel.project}
      componentId={id.data}
      projectId={panel.pageOps.projectId}
      projectDocId={projectDocId}
      canEdit={!panel.readOnly && can(panel.pageOps.role, "editProject")}
    />
  );
}

definePanel<ComponentEditorParams>({
  id: COMPONENT_EDITOR,
  titleKey: "components.editor.title",
  icon: "component",
  placement: "page",
  component: ComponentEditorPanel,
});
