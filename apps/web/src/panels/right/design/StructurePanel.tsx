import { locate } from "@virta/render/html-ops";
import { useCallback, useMemo } from "react";
import { usePageSource } from "../../../collab/usePageSource";
import { reportPageVids } from "../../../doc/orphans";
import {
  INSERTABLE_TAGS,
  fitsIn,
  insertMarkup,
  subtreeVids,
  WRAPPER_TAG,
  type InsertableTag,
} from "../../../editor/visual/structure";
import { useT } from "../../../i18n/hooks";
import { Button, Icon, Menu, Section, type IconName, type MenuEntry } from "../../../ui";
import { defineDesignSection, type DesignSectionProps } from "./design-sections";
import { useApply } from "./use-apply";
import type { ApplyResult, VisualEdit } from "../../../editor/visual/apply";
import "./structure.css";

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

const TAG_ICON: Readonly<Record<InsertableTag, IconName>> = {
  div: "layoutBlock",
  section: "section",
  p: "text",
  h1: "type",
  h2: "type",
  h3: "type",
  h4: "type",
  h5: "type",
  h6: "type",
  a: "link",
  button: "rect",
  img: "image",
  input: "rect",
  ul: "menu",
  li: "menu",
};

/** The vids in the page source, or null when it does not parse. */
function vidsOf(html: string): Map<string, { children: readonly string[] }> | null {
  try {
    return locate(html).elements;
  } catch {
    return null;
  }
}

/**
 * The Structure section of the Design tab (04 · Visual editor, mock `inspector.design`
 * Structure): select the parent, move the element among its siblings, duplicate, wrap in a
 * container, delete, and insert a common element after it. Every action is one html op through
 * `apply`, one undo step; the selection follows the element the action made.
 */
export function StructurePanel({ element }: DesignSectionProps) {
  const t = useT("common");
  const apply = useApply(element);
  const { source } = usePageSource(element.sourceDocId);
  const { placement, ancestors, selectElement, pageId } = element;
  const disabled = !element.editable || placement === null;
  const parent = ancestors.at(-1) ?? null;
  // The tag of the element's parent decides what may go next to it (`fitsIn`): only `li` in a list.
  const parentTag =
    placement === null || placement.parent === null
      ? null
      : parent?.vid === placement.parent
        ? parent.tag
        : undefined;
  const fits = (tag: string) => parentTag !== undefined && fitsIn(parentTag, tag);
  const canWrap = fits(WRAPPER_TAG) && fitsIn(WRAPPER_TAG, element.tag);

  const run = useCallback(
    (edit: VisualEdit, tag: string): ApplyResult => {
      const result = apply(edit);
      const created = result.status === "applied" ? result.created?.[0] : undefined;
      if (created !== undefined) selectElement({ vid: created, tag });
      return result;
    },
    [apply, selectElement],
  );

  const remove = () => {
    const vid = element.vid;
    const before = source ? vidsOf(source.get("html")) : null;
    if (vid === null || apply({ type: "remove" }).status !== "applied") return;
    selectElement(null);
    // Flows and snapshot steps pointing into the removed element are reported as orphaned.
    const after = source ? vidsOf(source.get("html")) : null;
    if (before && after) reportPageVids(pageId, subtreeVids(before, vid), new Set(after.keys()));
  };

  const insertItems = useMemo((): MenuEntry[] => {
    const texts = {
      text: t("design.structure.sample.text"),
      heading: t("design.structure.sample.heading"),
      link: t("design.structure.sample.link"),
      button: t("design.structure.sample.button"),
      item: t("design.structure.sample.item"),
    };
    const item = (tag: InsertableTag): MenuEntry => ({
      label: t(`design.structure.tag.${tag}`),
      icon: TAG_ICON[tag],
      onSelect: () => {
        run({ type: "insert", markup: insertMarkup(tag, texts) }, tag);
      },
    });
    const allowed = (tag: string) => parentTag !== undefined && fitsIn(parentTag, tag);
    const headings = new Set<string>(HEADINGS);
    const entries: MenuEntry[] = [];
    for (const tag of INSERTABLE_TAGS) {
      if (tag === "h1") {
        const fitting = HEADINGS.filter(allowed);
        if (fitting.length > 0) {
          entries.push({
            label: t("design.structure.tag.heading"),
            icon: "type",
            items: fitting.map(item),
          });
        }
      } else if (!headings.has(tag) && allowed(tag)) {
        entries.push(item(tag));
      }
    }
    return entries.length === 0
      ? entries
      : [{ heading: t("design.structure.insertAfter") }, ...entries];
  }, [t, run, parentTag]);

  const first = placement === null || placement.index <= 0;
  const last = placement === null || placement.index >= placement.siblings.length - 1;

  return (
    <Section
      className="vd-sec"
      data-testid="design-structure"
      aria-label={t("design.structure.title")}
      title={
        <span className="vd-sec__title">
          <Icon name="layers" size="sm" />
          {t("design.structure.title")}
        </span>
      }
    >
      <div className="vds-struct">
        <Button
          icon
          size="sm"
          variant="ghost"
          aria-label={t("design.structure.selectParent")}
          tip={t("design.structure.selectParent")}
          disabled={parent === null}
          onClick={() => {
            if (parent) selectElement({ vid: parent.vid, tag: parent.tag });
          }}
        >
          <Icon name="arrowUp" />
        </Button>
        <Button
          icon
          size="sm"
          variant="ghost"
          aria-label={t("design.structure.moveUp")}
          tip={t("design.structure.moveUp")}
          disabled={disabled || first}
          onClick={() => apply({ type: "move", direction: "up" })}
        >
          <Icon name="chevU" />
        </Button>
        <Button
          icon
          size="sm"
          variant="ghost"
          aria-label={t("design.structure.moveDown")}
          tip={t("design.structure.moveDown")}
          disabled={disabled || last}
          onClick={() => apply({ type: "move", direction: "down" })}
        >
          <Icon name="chevD" />
        </Button>
        <Button
          icon
          size="sm"
          variant="ghost"
          aria-label={t("design.structure.duplicate")}
          tip={t("design.structure.duplicate")}
          disabled={disabled}
          onClick={() => run({ type: "duplicate" }, element.tag)}
        >
          <Icon name="duplicate" />
        </Button>
        <Button
          icon
          size="sm"
          variant="ghost"
          aria-label={t("design.structure.wrap")}
          tip={t("design.structure.wrap")}
          disabled={disabled || !canWrap}
          onClick={() => run({ type: "wrap", tag: WRAPPER_TAG }, WRAPPER_TAG)}
        >
          <Icon name="wrapIn" />
        </Button>
        <Button
          icon
          size="sm"
          variant="ghost"
          aria-label={t("design.structure.delete")}
          tip={t("design.structure.delete")}
          disabled={disabled}
          onClick={remove}
        >
          <Icon name="trash" />
        </Button>
        {disabled || insertItems.length === 0 ? (
          <Button size="sm" className="vds-struct__insert" disabled>
            <Icon name="plus" />
            {t("design.structure.insert")}
          </Button>
        ) : (
          <Menu
            aria-label={t("design.structure.insertMenu")}
            placement="bottom-end"
            items={insertItems}
            trigger={
              <Button size="sm" className="vds-struct__insert">
                <Icon name="plus" />
                {t("design.structure.insert")}
              </Button>
            }
          />
        )}
      </div>
    </Section>
  );
}

defineDesignSection({ id: "structure", order: 90, component: StructurePanel });
