import { can, readComponents, type Component, type ProjectDocAccessor } from "@virta/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import {
  createFrameSlots,
  useFrameSlot,
  type FrameSlots,
} from "../../panels/left/components/frame-slots";
import { useInstanceCounts } from "../../panels/left/components/useInstanceCounts";
import { useLeftPanel } from "../../panels/left/left-context";
import { definePanel, openPanel } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  cx,
  EmptyState,
  Icon,
  Segmented,
  Skeleton,
  Text,
  Tooltip,
  useToast,
} from "../../ui";
import { COMPONENT_EDITOR, type ComponentEditorParams } from "../components/editor/ComponentEditor";
import { PreviewFrame } from "../components/editor/ComponentPreview";
import {
  attributeString,
  defaultPropValue,
  escapeText,
  previewCss,
  propAttribute,
} from "../components/editor/playground";
import {
  libraryLayout,
  moveLibraryComponent,
  readPageOrder,
  resetLibraryOrder,
  type LibrarySection,
} from "./library-board";
import "./library-page.css";

export const LIBRARY_PAGE = "library.page";

/** The page behind the previews (frame content, not interface): it does not follow the theme. */
const SURFACES = {
  light: { scheme: "light", background: "#fbf8f2" },
  sand: { scheme: "light", background: "#e9e1d0" },
  dark: { scheme: "dark", background: "#171916" },
} as const;
type Surface = keyof typeof SURFACES;

/**
 * Live section previews at once: each runs the engine over up to `MAX_LIBRARY_CELLS` cells. More
 * than the components panel's thumbnails, as a page shows more sections than a sidebar shows
 * cards: enough for every section on a large screen.
 */
export const MAX_LIBRARY_FRAMES = 16;

/** Height of a section's placeholder before its preview has ever been measured. */
const PLACEHOLDER_HEIGHT = 120;

const sameJson = <T,>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Page markup of a section: one instance per combination, its props at their defaults. */
function sectionHtml(section: LibrarySection, defaultCaption: string): string {
  const { component, combos } = section;
  const props: [string, string][] = [];
  for (const prop of component.props) {
    const attribute = propAttribute(prop, defaultPropValue(prop));
    if (attribute !== null) props.push([prop.name, attribute]);
  }
  const cells = combos.map((combo) => {
    const variant = Object.entries(combo);
    const caption =
      variant.length === 0
        ? defaultCaption
        : variant.map(([name, value]) => `${name}=${value}`).join(" ");
    return (
      `<div class="pv-cell"><${component.tag}${attributeString([...variant, ...props])}>` +
      `</${component.tag}><span class="pv-cap">${escapeText(caption)}</span></div>`
    );
  });
  return `<div class="pv-grid">${cells.join("")}</div>`;
}

type PreviewProps = {
  id: string;
  slots: FrameSlots;
  /** The scrolling canvas of the page: sections inside it ask for a frame first. */
  root: HTMLElement | null;
  project: ProjectDocAccessor;
  html: string;
  css: string;
  background: string;
  title: string;
  loading: string;
};

/**
 * A section's preview: a live frame only while the section is on screen (or near it) and holds
 * one of the page's frame slots, sections on screen before those near it; otherwise a loading
 * placeholder keeps the height it last had, so the page does not jump while scrolling.
 */
function SectionPreview({
  id,
  slots,
  root,
  project,
  html,
  css,
  background,
  title,
  loading,
}: PreviewProps) {
  const { observe, on } = useFrameSlot(id, slots, {
    margin: "240px 0px",
    root,
    viewportFirst: true,
  });
  const box = useRef<HTMLDivElement | null>(null);
  const observeBox = useCallback(
    (element: HTMLDivElement | null) => {
      box.current = element;
      return observe(element);
    },
    [observe],
  );
  const [reserved, setReserved] = useState<number | null>(null);
  useEffect(() => {
    const element = box.current;
    if (!on || !element) return;
    const observer = new ResizeObserver(() => {
      if (element.offsetHeight > 0) setReserved(element.offsetHeight);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [on]);
  return (
    <div ref={observeBox} style={on ? undefined : { height: reserved ?? PLACEHOLDER_HEIGHT }}>
      {on ? (
        <PreviewFrame
          project={project}
          html={html}
          css={css}
          title={title}
          className="lp-sec__pv"
        />
      ) : (
        <div className="lp-sec__ph" style={{ background }}>
          <Skeleton label={loading} />
        </div>
      )}
    </div>
  );
}

type PageProps = {
  project: ProjectDocAccessor;
  projectId: string;
  /** The user may edit the project: reordering writes it. */
  canEdit: boolean;
  libraryName: string;
};

/**
 * The library page (07 · Library page, mock `library.page`): every component of the project
 * library in all its variant combinations, rendered by the real engine, in sections grouped by
 * category. It regenerates from the components on each change; the order set by hand (drag by
 * the handle or the arrows) is stored and wins over the generated one until "Regenerate".
 */
export function LibraryPage({ project, projectId, canEdit, libraryName }: PageProps) {
  const t = useT("common");
  const toast = useToast();
  const [surface, setSurface] = useState<Surface>("light");
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [slots] = useState(() => createFrameSlots(MAX_LIBRARY_FRAMES));
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const components = useYValue(project.library.y, () => readComponents(project), sameJson) ?? [];
  const order =
    useYValue(project.library.y, () => readPageOrder(project.library.y), sameJson) ?? {};
  const categories = libraryLayout(components, order);
  const countKey = components.map((component) => `${component.id}:${component.tag}`).join(",");
  const { counts } = useInstanceCounts(projectId, countKey);
  const css = `${previewCss(SURFACES[surface].scheme)}:root{background:${SURFACES[surface].background}}`;
  const defaultCaption = t("components.editor.preview.defaultCaption");

  const move = (ids: Component["id"][], from: number, to: number) => {
    if (moveLibraryComponent(project.library.y, ids, from, to)) {
      toast({ message: t("libraryPage.orderUpdated"), icon: "reorder" });
    }
  };

  return (
    <div className="lp">
      <div className="lp-bar">
        <Badge>
          <Icon name="folder" size="sm" />
          {libraryName}
        </Badge>
        <Text variant="micro">{t("libraryPage.summary", { count: components.length })}</Text>
        <span className="lp-spacer" />
        <Segmented
          aria-label={t("libraryPage.background")}
          value={surface}
          options={[
            { value: "light", label: t("libraryPage.light") },
            { value: "sand", label: t("libraryPage.sand") },
            { value: "dark", label: t("libraryPage.dark") },
          ]}
          onValueChange={setSurface}
        />
        <Button
          size="sm"
          disabled={!canEdit || Object.keys(order).length === 0}
          onClick={() => {
            if (resetLibraryOrder(project.library.y)) {
              toast({ message: t("libraryPage.regenerated"), icon: "check" });
            }
          }}
        >
          <Icon name="replay" />
          {t("libraryPage.regenerate")}
        </Button>
      </div>
      {components.length === 0 ? (
        <div className="lp-canvas">
          <EmptyState icon="component" title={t("libraryPage.empty.title")}>
            {t("libraryPage.empty.body")}
          </EmptyState>
        </div>
      ) : (
        <div className="lp-canvas" ref={setCanvas}>
          {canEdit ? (
            <Text variant="micro" className="lp-hint">
              <Icon name="reorder" size="sm" />
              {t("libraryPage.hint")}
            </Text>
          ) : null}
          <div className="lp-cats">
            {categories.map(({ category, sections }) => {
              const ids = sections.map((section) => section.component.id);
              return (
                <section
                  key={category ?? ""}
                  className={cx("lp-cat", sections.length > 1 && "is-wide")}
                  aria-label={category ?? t("libraryPage.uncategorized")}
                >
                  {categories.length > 1 || category !== null ? (
                    <h3 className="lp-cat__name">{category ?? t("libraryPage.uncategorized")}</h3>
                  ) : null}
                  <div className="lp-grid">
                    {sections.map((section, index) => {
                      const { component } = section;
                      const uses = counts?.[component.id];
                      return (
                        <article
                          key={component.id}
                          className={cx(
                            "lp-sec",
                            dragging === component.id && "is-drag",
                            over === component.id && dragging !== component.id && "is-over",
                          )}
                          aria-label={component.name}
                          draggable={canEdit}
                          onDragStart={(event) => {
                            setDragging(component.id);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", component.id);
                          }}
                          onDragOver={(event) => {
                            if (dragging === null || !ids.includes(dragging as Component["id"])) {
                              return;
                            }
                            event.preventDefault();
                            setOver(component.id);
                          }}
                          onDragLeave={() => {
                            setOver((current) => (current === component.id ? null : current));
                          }}
                          onDrop={(event) => {
                            event.preventDefault();
                            const from = ids.indexOf(dragging as Component["id"]);
                            setDragging(null);
                            setOver(null);
                            if (from !== -1) move(ids, from, index);
                          }}
                          onDragEnd={() => {
                            setDragging(null);
                            setOver(null);
                          }}
                        >
                          <header className="lp-sec__head">
                            {canEdit ? (
                              <Tooltip content={t("libraryPage.grip")}>
                                <span className="lp-sec__grip">
                                  <Icon name="grip" />
                                </span>
                              </Tooltip>
                            ) : null}
                            <div className="lp-sec__t">
                              <b>{component.name}</b>
                              <Text variant="mono" className="lp-sec__tag">
                                {`<${component.tag}>`}
                              </Text>
                            </div>
                            <Badge>{t("libraryPage.variants", { count: section.total })}</Badge>
                            {uses === undefined ? null : (
                              <Text variant="micro">{t("libraryPage.uses", { count: uses })}</Text>
                            )}
                            <span className="lp-spacer" />
                            <Button
                              variant="ghost"
                              size="sm"
                              icon
                              aria-label={t("libraryPage.moveUp", { name: component.name })}
                              disabled={!canEdit || index === 0}
                              onClick={() => {
                                move(ids, index, index - 1);
                              }}
                            >
                              <Icon name="arrowUp" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              icon
                              aria-label={t("libraryPage.moveDown", { name: component.name })}
                              disabled={!canEdit || index === sections.length - 1}
                              onClick={() => {
                                move(ids, index, index + 1);
                              }}
                            >
                              <Icon name="arrowDown" />
                            </Button>
                            <Button
                              size="sm"
                              onClick={() => {
                                openPanel(COMPONENT_EDITOR, {
                                  componentId: component.id,
                                } satisfies ComponentEditorParams);
                              }}
                            >
                              {t("libraryPage.edit")}
                            </Button>
                          </header>
                          <SectionPreview
                            id={component.id}
                            slots={slots}
                            root={canvas}
                            project={project}
                            html={sectionHtml(section, defaultCaption)}
                            css={css}
                            background={SURFACES[surface].background}
                            title={t("libraryPage.preview", { name: component.name })}
                            loading={t("libraryPage.loading", { name: component.name })}
                          />
                          {section.total > section.combos.length ? (
                            <Text variant="micro" className="lp-sec__more">
                              {t("libraryPage.truncated", {
                                shown: section.combos.length,
                                total: section.total,
                              })}
                            </Text>
                          ) : null}
                        </article>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function LibraryPagePanel() {
  const t = useT("common");
  const panel = useLeftPanel();
  if (!panel) {
    return (
      <EmptyState icon="library" title={t("libraryPage.empty.title")}>
        {t("libraryPage.empty.body")}
      </EmptyState>
    );
  }
  return (
    <LibraryPage
      project={panel.project}
      projectId={panel.pageOps.projectId}
      canEdit={!panel.readOnly && can(panel.pageOps.role, "editProject")}
      libraryName={t("left.components.projectLibrary")}
    />
  );
}

definePanel({
  id: LIBRARY_PAGE,
  titleKey: "libraryPage.title",
  icon: "library",
  placement: "page",
  component: LibraryPagePanel,
});
