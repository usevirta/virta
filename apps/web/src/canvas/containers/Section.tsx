import { BoardId } from "@virta/schema";
import { renameNode, sectionColorOf, type SectionColor } from "@virta/schema/ops";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import * as Y from "yjs";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { InlineName } from "../../panels/left/InlineName";
import { Icon } from "../../ui";
import type { NodeRendererProps } from "../nodes/registry";
import "./containers.css";

/**
 * Event the selection layer sends to the element of a section (`[data-node-id]`) when its title
 * is double clicked: the title turns into a name field.
 */
export const SECTION_RENAME_EVENT = "virta:section-rename";

type SectionView = { wireframe: boolean; name: string; fill: SectionColor };

function readSection(node: Y.Map<unknown>): SectionView {
  const name: unknown = node.get("name");
  return {
    wireframe: node.get("role") === "wireframe",
    name: typeof name === "string" ? name : "",
    fill: sectionColorOf(node.get("fill")),
  };
}

const sameSection = (a: SectionView, b: SectionView) =>
  a.name === b.name && a.fill === b.fill && a.wireframe === b.wireframe;

/** The section color as a CSS value (fixed palette, the same in both themes). */
export const sectionFill = (color: SectionColor) => `var(--section-${color})`;

/** The board a node map belongs to (its nodes map sits in the board map). */
function boardIdOf(node: Y.Map<unknown>) {
  const board = node.parent?.parent;
  const id = BoardId.safeParse(board instanceof Y.Map ? board.get("id") : undefined);
  return id.success ? id.data : null;
}

/**
 * Section (03 · Node types, mock `.bd-section`): a named area tinted with its color, below its
 * children. Its title chip keeps a constant screen size; a double click on it renames the section.
 */
export function Section({ id, node, project }: NodeRendererProps) {
  const t = useT("common");
  const view = useYValue(node, () => readSection(node), sameSection);
  const ref = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState(false);

  useEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    const onRename = () => {
      setRenaming(true);
    };
    host.addEventListener(SECTION_RENAME_EVENT, onRename);
    return () => {
      host.removeEventListener(SECTION_RENAME_EVENT, onRename);
    };
  }, []);

  if (!view) return null;
  const name = view.name || t("whiteboard.section.untitled");
  return (
    <div
      ref={ref}
      className="nd-section"
      data-wireframe={view.wireframe || undefined}
      data-color={view.fill}
      style={{ "--sec": sectionFill(view.fill) } as CSSProperties}
    >
      <div className="nd-section__title">
        <span className="nd-section__chip">
          <Icon name={view.wireframe ? "wireframe" : "section"} size="sm" />
          {renaming ? (
            <InlineName
              value={view.name}
              label={t("whiteboard.section.name")}
              onCommit={(next) => {
                const boardId = boardIdOf(node);
                if (boardId) renameNode(project, boardId, id, next);
                setRenaming(false);
              }}
              onCancel={() => {
                setRenaming(false);
              }}
            />
          ) : (
            <span className="nd-section__name">{name}</span>
          )}
        </span>
      </div>
    </div>
  );
}

/** Group (03 · Node types): no background of its own; selection draws its bounds. */
export function GroupNode() {
  return null;
}
