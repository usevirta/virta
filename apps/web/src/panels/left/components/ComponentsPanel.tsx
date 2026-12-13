import {
  can,
  LibraryId,
  createComponent,
  newId,
  readComponents,
  type Component,
  type ComponentId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { externalComponents } from "@virta/schema/ops";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useApi } from "../../../app/api-context";
import { useErrorMessage } from "../../../app/use-error-message";
import { useLinkedLibraries } from "../../../canvas/frame/linked-libraries";
import { useYValue } from "../../../collab/useYValue";
import { endComponentDrag, startComponentDrag } from "../../../editor/visual/component-drag";
import { instanceMarkup } from "../../../editor/visual/insert-instance";
import { useSelectedElement } from "../../../editor/visual/useSelectedElement";
import { componentsApi } from "../../../features/components/components-api";
import {
  COMPONENT_EDITOR,
  type ComponentEditorParams,
} from "../../../features/components/editor/ComponentEditor";
import { PreviewFrame } from "../../../features/components/editor/ComponentPreview";
import { IMPORTS_PANEL, type ImportsParams } from "../../../features/imports/imports-panel";
import { LIBRARY_PAGE } from "../../../features/libraries/LibraryPage";
import { useT } from "../../../i18n/hooks";
import { openPanel } from "../../../shell/panels/registry";
import { Badge, Button, cx, EmptyState, Icon, Search, Text, Tooltip, useToast } from "../../../ui";
import { useLeftPanel } from "../left-context";
import {
  externalLibraries,
  groupComponents,
  newComponentTag,
  type PanelLibrary,
} from "./components-model";
import { createFrameSlots, useFrameSlot, type FrameSlots } from "./frame-slots";
import { thumbnail } from "./thumbnail";
import { useInstanceCounts } from "./useInstanceCounts";
import "./components-panel.css";

const sameJson = <T,>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * How long a click waits before inserting, so the first click of a double-click (which opens the
 * editor) never inserts: browsers do not expose the system double-click time, and 500 ms is the
 * longest common default (Windows; macOS defaults shorter).
 */
export const DOUBLE_CLICK_MS = 500;

const openEditor = (componentId: ComponentId) => {
  openPanel(COMPONENT_EDITOR, { componentId } satisfies ComponentEditorParams);
};

/**
 * Components tab of the left panel (07 · Instance, M5-06): the components of the libraries the
 * project sees, grouped by library and category, searchable, each with a live thumbnail and its
 * number of uses (one batch count for the whole panel). Clicking one inserts an instance into the
 * element selected in a frame in edit mode (default prop values and slot placeholders,
 * `insertInto`), once the double-click time passed; dragging one into a frame in edit mode inserts
 * it where it is dropped; double-clicking or its edit button opens the master in the component
 * editor. A tag two components share (created at once by two people) renders neither: both are
 * marked and cannot be inserted until one is renamed. "New component" creates a master in the
 * project library and opens it. The tags of ESM imports (M5-15) follow as external libraries:
 * inserted like components, never opened in the editor nor dragged.
 */
export function ComponentsPanel() {
  const t = useT("common");
  const panel = useLeftPanel();
  if (!panel) return null;
  return (
    <ComponentsList
      project={panel.project}
      projectId={panel.pageOps.projectId}
      canEdit={!panel.readOnly && can(panel.pageOps.role, "editProject")}
      libraryName={t("left.components.projectLibrary")}
    />
  );
}

type ListProps = {
  project: ProjectDocAccessor;
  projectId: string;
  canEdit: boolean;
  libraryName: string;
};

function ComponentsList({ project, projectId, canEdit, libraryName }: ListProps) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const components = useYValue(project.library.y, () => readComponents(project), sameJson) ?? [];
  const externals = useYValue(project.imports.y, () => externalComponents(project), sameJson) ?? [];
  const external = externalLibraries(externals);
  const linked = useLinkedLibraries(project);
  const libraries: PanelLibrary[] = [
    { id: "project", name: libraryName, scope: "project", components },
    ...linked.tokens.map(({ libraryId, name }): PanelLibrary => ({
      id: libraryId,
      name,
      scope: "linked",
      components: linked.components.filter((c) => c.libraryId === libraryId),
    })),
    ...external,
  ];
  const groups = groupComponents(libraries, query);
  const conflicts = new Set<string>();
  const seen = new Set<string>();
  for (const component of libraries.flatMap((library) => library.components)) {
    if (seen.has(component.tag)) conflicts.add(component.tag);
    seen.add(component.tag);
  }
  const countKey = components.map((component) => `${component.id}:${component.tag}`).join(",");
  const { counts, recount } = useInstanceCounts(projectId, countKey);
  const [slots] = useState(() => createFrameSlots());
  const selection = useSelectedElement();
  const target =
    selection.status === "element" && selection.element.editable ? selection.element : null;

  // Why a click cannot insert: nothing selected, a lock held by someone else, a viewer...
  const cannotInsert = (component: Component) => {
    const selected = selection.status === "element" ? selection.element : null;
    if (selected === null) {
      return {
        message: t("left.components.selectFirst", { name: component.name }),
        icon: "component" as const,
      };
    }
    const holder = selected.lock.lockedBy;
    if (holder) {
      return { message: t("design.element.heldBy", { name: holder.name }), icon: "lock" as const };
    }
    if (!canEdit) return { message: t("left.components.viewOnly"), icon: "lock" as const };
    if (selected.vid === null) {
      return { message: t("design.element.notInSource"), icon: "warning" as const };
    }
    return { message: t("design.apply.locked"), icon: "lock" as const };
  };

  /**
   * The insert a click asks for, bound to what is selected when the click happens: the click runs
   * it after the double-click time, and a selection changed meanwhile does not move the instance.
   */
  const prepareInsert = (component: Component): (() => void) => {
    if (conflicts.has(component.tag)) {
      const message = t("left.components.conflict", { tag: component.tag });
      return () => {
        toast({ message, icon: "warning" });
      };
    }
    if (target === null) {
      const refusal = cannotInsert(component);
      return () => {
        toast(refusal);
      };
    }
    const at = target;
    return () => {
      // `apply` checks the lock when it runs, not when the click happened.
      const result = at.apply({ type: "insertInto", markup: instanceMarkup(component) });
      if (result.status === "applied") {
        const created = result.created?.[0];
        if (created !== undefined) at.selectElement({ vid: created, tag: component.tag });
        recount();
      } else if (result.status === "locked") {
        toast({ message: t("design.apply.locked"), icon: "lock" });
      } else if (result.status === "rejected") {
        toast({ message: t("design.apply.failed"), icon: "warning" });
      }
    };
  };

  const create = async () => {
    const prefix = project.library.get("prefix") ?? "";
    const id: ComponentId = newId<"ComponentId">();
    const taken = new Set(components.map((component) => component.tag));
    const count = components.length + 1;
    setCreating(true);
    try {
      await componentsApi(api).create(projectId, id);
      const result = createComponent(
        project,
        {
          id,
          tag: newComponentTag(prefix, taken),
          name: t("left.components.newName", { count }),
          slots: [{ name: "" }],
        },
        {},
        "user",
      );
      if (result.ok) openEditor(id);
      else toast({ message: t(`components.editor.errors.${result.error}`), icon: "warning" });
    } catch (error) {
      toast({ message: errorMessage(error), icon: "warning" });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="cp">
      <div className="cp-search">
        <Search
          label={t("left.components.search")}
          placeholder={t("left.components.search")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      </div>
      {groups.length === 0 ? (
        <EmptyState
          icon="search"
          title={t("left.components.noMatch.title")}
          className="shell-tab-empty"
        >
          {t("left.components.noMatch.body")}
        </EmptyState>
      ) : (
        groups.map(({ library, categories }) => (
          <section key={library.id} className="cp-lib" aria-label={library.name}>
            <header className="sb-h">
              <Tooltip
                content={
                  library.scope === "external"
                    ? t("left.components.manageImports")
                    : t("libraryPage.open")
                }
              >
                <Button
                  variant="ghost"
                  size="sm"
                  className="cp-lib__name"
                  onClick={() => {
                    if (library.scope === "external") {
                      openPanel(IMPORTS_PANEL, { tab: "esm" } satisfies ImportsParams);
                    } else if (library.scope === "linked")
                      openPanel(LIBRARY_PAGE, { libraryId: library.id });
                    else openPanel(LIBRARY_PAGE);
                  }}
                >
                  <Icon name="library" size="sm" />
                  {library.name}
                </Button>
              </Tooltip>
              <Badge>{t(`left.components.scope.${library.scope}`)}</Badge>
            </header>
            {categories.length === 0 ? (
              <Text variant="micro" className="cp-empty">
                {t("left.components.emptyLibrary")}
              </Text>
            ) : (
              categories.map(({ category, components: list }) => (
                <div key={category ?? ""} className="cp-cat">
                  {categories.length > 1 || category !== null ? (
                    <h4 className="cp-cat__name">
                      {category ?? t("left.components.uncategorized")}
                    </h4>
                  ) : null}
                  <ul className="cp-comps" aria-label={category ?? library.name}>
                    {list.map((component) => (
                      <ComponentCard
                        key={component.id}
                        project={project}
                        projectId={projectId}
                        component={component}
                        uses={counts?.[component.id] ?? null}
                        conflict={conflicts.has(component.tag)}
                        external={library.scope === "external"}
                        linkedId={library.scope === "linked" ? library.id : undefined}
                        insertable={target !== null}
                        slots={slots}
                        prepareInsert={() => prepareInsert(component)}
                        onDropped={recount}
                      />
                    ))}
                  </ul>
                </div>
              ))
            )}
          </section>
        ))
      )}
      <footer className="sb-foot cp-foot">
        <Button size="sm" disabled={!canEdit || creating} onClick={() => void create()}>
          <Icon name="plus" />
          {t("left.components.new")}
        </Button>
      </footer>
    </div>
  );
}

type CardProps = {
  project: ProjectDocAccessor;
  projectId: string;
  component: Component;
  /** Instances in the project (batch count); null while unknown. */
  uses: number | null;
  /** Another component has the same tag: neither renders, so it cannot be inserted. */
  conflict: boolean;
  /** A tag of an ESM import: inserted by a click only, never opened in the editor. */
  external: boolean;
  linkedId: string | undefined;
  /** An element is selected in a frame in edit mode, with the lock: clicking inserts. */
  insertable: boolean;
  slots: FrameSlots;
  /** The insert of a click, bound to the selection at click time (run now or after a delay). */
  prepareInsert: () => () => void;
  /** Dragged somewhere that took it (a frame inserted it): the counts are out of date. */
  onDropped: () => void;
};

function ComponentCard({
  project,
  projectId,
  component,
  uses,
  conflict,
  external,
  linkedId,
  insertable,
  slots,
  prepareInsert,
  onDropped,
}: CardProps) {
  const t = useT("common");
  const { observe, on: live } = useFrameSlot(component.id, slots);
  const tip = conflict
    ? t("left.components.conflict", { tag: component.tag })
    : insertable
      ? t("left.components.insertTip")
      : t("left.components.selectTip");
  // The click waits out the double-click time, then inserts where the selection was at the click.
  const clickTimer = useRef<number | null>(null);
  const cancelClick = () => {
    if (clickTimer.current !== null) window.clearTimeout(clickTimer.current);
    clickTimer.current = null;
  };
  useEffect(() => cancelClick, []);
  const click = (event: MouseEvent) => {
    // Keyboard activation (Enter, Space) has no double-click, nor does an external tag: insert now.
    if (event.detail === 0 || (external && event.detail === 1)) {
      prepareInsert()();
      return;
    }
    if (event.detail > 1) return;
    cancelClick();
    const run = prepareInsert();
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = null;
      run();
    }, DOUBLE_CLICK_MS);
  };
  return (
    <li className={cx("cp-comp", conflict && "is-conflict")} ref={observe}>
      <span className="cp-comp__prev">
        {live ? (
          <PreviewFrame
            project={project}
            {...thumbnail(component)}
            title={t("left.components.thumbnail", { name: component.name })}
            className="cp-comp__frame"
            fit="fill"
          />
        ) : (
          <span className="cp-comp__ph" data-testid="thumbnail-placeholder">
            <Icon name="component" />
          </span>
        )}
      </span>
      <span className="cp-comp__name v-ellipsis">{component.name}</span>
      {conflict ? (
        <Badge className="cp-comp__conflict">
          <Icon name="warning" size="sm" />
          {t("left.components.conflictBadge")}
        </Badge>
      ) : (
        <Text variant="micro" className="cp-comp__uses">
          {external
            ? t("left.components.externalElement")
            : uses === null
              ? component.tag
              : t("left.components.uses", { count: uses })}
        </Text>
      )}
      {/* The whole card is the button; the thumbnail iframe stays out of it. */}
      <Tooltip content={tip}>
        <button
          type="button"
          className="cp-comp__main"
          draggable={!conflict && !external}
          aria-label={t("left.components.insert", { name: component.name })}
          aria-disabled={conflict || undefined}
          onClick={click}
          onDoubleClick={() => {
            if (external || linkedId) return;
            cancelClick();
            openEditor(component.id);
          }}
          onDragStart={(event) => {
            if (external) {
              event.preventDefault();
              return;
            }
            cancelClick();
            event.dataTransfer.effectAllowed = "copy";
            startComponentDrag(event.dataTransfer, {
              componentId: component.id,
              projectId,
              ...(linkedId ? { libraryId: LibraryId.parse(linkedId) } : {}),
            });
          }}
          onDragEnd={(event) => {
            endComponentDrag();
            if (event.dataTransfer.dropEffect !== "none") onDropped();
          }}
        />
      </Tooltip>
      {external || linkedId ? null : (
        <Button
          icon
          variant="ghost"
          size="sm"
          className="cp-comp__edit"
          aria-label={t("left.components.edit", { name: component.name })}
          tip={t("left.components.edit", { name: component.name })}
          onClick={() => {
            openEditor(component.id);
          }}
        >
          <Icon name="design" />
        </Button>
      )}
    </li>
  );
}
