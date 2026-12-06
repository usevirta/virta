import { createGridStyle, deleteGridStyle, slugify, updateGridStyle } from "@virta/tokens";
import { useMemo } from "react";
import { useT } from "../../../i18n/hooks";
import { Field, Row, RowLabel } from "../../../ui";
import { useEditor } from "../editor-context";
import { BindableField } from "./BindableField";
import {
  freshStyleName,
  GRID_FIELDS,
  INVALID,
  GRID_BINDINGS,
  gridPreview,
  parseNumber,
  sortedStyles,
} from "./style-model";
import { StyleCard } from "./StyleCard";
import type { GridStyle } from "@virta/schema";

/** Width the thumbnail stands for when the grid has no max width. */
const FRAME_WIDTH = 1440;

function GridThumbnail({ style }: { style: GridStyle }) {
  const { index } = useEditor();
  const grid = gridPreview(style, index);
  const frame = grid.maxWidth ?? FRAME_WIDTH;
  const scale = 144 / frame;
  return (
    <div
      className="tk-gridprev"
      aria-hidden="true"
      style={{
        paddingInline: Math.max(1, grid.margin * scale),
        columnGap: Math.max(1, grid.gutter * scale),
      }}
    >
      {Array.from({ length: Math.min(grid.columns, 24) }, (_, column) => (
        <span key={column} />
      ))}
    </div>
  );
}

function GridStyleCard({ style }: { style: GridStyle }) {
  const t = useT("tokens");
  const { project, run, readOnly, fail } = useEditor();
  const patch = (change: Partial<Omit<GridStyle, "id">>) => {
    run(() => {
      updateGridStyle(project, style.id, change, "user");
    });
  };
  const label = (field: string) => {
    const name = t(`styles.grid.${field}`);
    return t("styles.field", { field: name, style: style.name });
  };
  // A number field of the style that is a plain literal: empty clears the optional max width.
  const number = (
    key: "columns" | "maxWidth",
    pre: string,
    commit: (value: number | undefined) => void,
    optional: boolean,
  ) => {
    const current = style[key];
    return (
      <Field
        key={`${key}-${String(current)}`}
        pre={pre}
        aria-label={label(key)}
        defaultValue={current === undefined ? "" : String(current)}
        readOnly={readOnly}
        onBlur={(event) => {
          const text = event.target.value.trim();
          if (text === String(current ?? "")) return;
          const value = parseNumber(text);
          if (text === "" && optional) {
            commit(undefined);
          } else if (value === undefined) {
            event.target.value = current === undefined ? "" : String(current);
            fail(INVALID.number);
          } else {
            commit(value);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    );
  };

  return (
    <StyleCard
      name={style.name}
      cssName={`.grid-${slugify(style.name)}`}
      preview={<GridThumbnail style={style} />}
      onRename={(name) => {
        patch({ name });
      }}
      onDelete={() => {
        run(() => {
          deleteGridStyle(project, style.id, "user");
        });
      }}
    >
      {number(
        "columns",
        t("styles.grid.pre.columns"),
        (value) => {
          if (value !== undefined) patch({ columns: value });
        },
        false,
      )}
      <BindableField
        label={label(GRID_FIELDS.gutter)}
        pre={t("styles.grid.pre.gutter")}
        value={style.gutter}
        binding={GRID_BINDINGS.gutter}
        parse={parseNumber}
        invalidKey={INVALID.number}
        onChange={(next) => {
          patch({ gutter: next as GridStyle["gutter"] });
        }}
      />
      <BindableField
        label={label(GRID_FIELDS.margin)}
        pre={t("styles.grid.pre.margin")}
        value={style.margin}
        binding={GRID_BINDINGS.margin}
        parse={parseNumber}
        invalidKey={INVALID.number}
        onChange={(next) => {
          patch({ margin: next as GridStyle["margin"] });
        }}
      />
      {number(
        "maxWidth",
        t("styles.grid.pre.maxWidth"),
        (value) => {
          patch({ maxWidth: value });
        },
        true,
      )}
    </StyleCard>
  );
}

/** Grid styles: a column overlay thumbnail, the column count, gutter, margin and max width. */
export function GridStyleEditor() {
  const t = useT("tokens");
  const { project, tokens, readOnly, run } = useEditor();
  const styles = useMemo(() => sortedStyles(tokens.gridStyles), [tokens.gridStyles]);

  const create = () => {
    const name = freshStyleName(
      t("styles.grid.newName"),
      styles.map((style) => style.name),
    );
    run(() => {
      createGridStyle(project, { name, columns: 12, gutter: 16, margin: 24 }, "user");
    });
  };

  return (
    <>
      <ul className="tk-styles" aria-label={t("tabs.grid")}>
        {styles.map((style) => (
          <GridStyleCard key={style.id} style={style} />
        ))}
      </ul>
      {styles.length === 0 ? <p className="tk-none">{t("styles.grid.none")}</p> : null}
      {readOnly ? null : (
        <Row as="button" icon="plus" className="tk-addrow" onClick={create}>
          <RowLabel>{t("styles.grid.create")}</RowLabel>
        </Row>
      )}
    </>
  );
}
