import { createTextStyle, deleteTextStyle, slugify, updateTextStyle } from "@virta/tokens";
import { useMemo } from "react";
import { useT } from "../../../i18n/hooks";
import { Row, RowLabel, Select } from "../../../ui";
import { FamilyPicker } from "../../fonts/FontsManager";
import { useEditor } from "../editor-context";
import { BindableField } from "./BindableField";
import {
  freshStyleName,
  INVALID,
  parseFontFamily,
  parseLineHeight,
  parseNumber,
  sortedStyles,
  TEXT_BINDINGS,
  TEXT_TRANSFORMS,
  textPreviewCss,
} from "./style-model";
import { StyleCard } from "./StyleCard";
import type { TextStyle } from "@virta/schema";

type FieldKey = "fontFamily" | "fontWeight" | "fontSize" | "lineHeight" | "letterSpacing";

function TextStyleCard({ style }: { style: TextStyle }) {
  const t = useT("tokens");
  const { project, index, run, readOnly } = useEditor();
  const css = useMemo(() => textPreviewCss(style, index), [style, index]);
  const patch = (change: Partial<Omit<TextStyle, "id">>) => {
    run(() => {
      updateTextStyle(project, style.id, change, "user");
    });
  };
  const label = (field: FieldKey) => {
    const name = t(`styles.text.${field}`);
    return t("styles.field", { field: name, style: style.name });
  };
  const transformName = t("styles.text.textTransform");
  const field = (
    key: FieldKey,
    pre: string,
    parse: Parameters<typeof BindableField>[0]["parse"],
    invalidKey: string,
  ) => (
    <BindableField
      label={label(key)}
      pre={pre}
      value={style[key]}
      binding={TEXT_BINDINGS[key]}
      parse={parse}
      invalidKey={invalidKey}
      onChange={(next) => {
        patch({ [key]: next });
      }}
    />
  );

  return (
    <StyleCard
      name={style.name}
      cssName={`.ts-${slugify(style.name)}`}
      preview={
        <span className="tk-sample" style={css}>
          {t("styles.text.sample")}
        </span>
      }
      onRename={(name) => {
        patch({ name });
      }}
      onDelete={() => {
        run(() => {
          deleteTextStyle(project, style.id, "user");
        });
      }}
    >
      {field("fontFamily", t("styles.text.pre.fontFamily"), parseFontFamily, INVALID.value)}
      <FamilyPicker
        project={project}
        disabled={readOnly}
        onPick={(fontFamily) => patch({ fontFamily })}
      />
      {field("fontSize", t("styles.text.pre.fontSize"), parseNumber, INVALID.number)}
      {field("fontWeight", t("styles.text.pre.fontWeight"), parseNumber, INVALID.number)}
      {field("lineHeight", t("styles.text.pre.lineHeight"), parseLineHeight, INVALID.value)}
      {field("letterSpacing", t("styles.text.pre.letterSpacing"), parseNumber, INVALID.number)}
      <Select
        size="sm"
        aria-label={t("styles.field", { field: transformName, style: style.name })}
        value={style.textTransform ?? TEXT_TRANSFORMS[0]}
        disabled={readOnly}
        onChange={(event) => {
          patch({ textTransform: event.target.value as (typeof TEXT_TRANSFORMS)[number] });
        }}
      >
        {TEXT_TRANSFORMS.map((value) => (
          <option key={value} value={value}>
            {t(`styles.text.transforms.${value}`)}
          </option>
        ))}
      </Select>
    </StyleCard>
  );
}

/** Text styles: preview, name, and every field as a literal or a variable. */
export function TextStyleEditor() {
  const t = useT("tokens");
  const { project, tokens, readOnly, run } = useEditor();
  const styles = useMemo(() => sortedStyles(tokens.textStyles), [tokens.textStyles]);

  const create = () => {
    const name = freshStyleName(
      t("styles.text.newName"),
      styles.map((style) => style.name),
    );
    run(() => {
      createTextStyle(
        project,
        {
          name,
          fontFamily: "system-ui, sans-serif",
          fontWeight: 400,
          fontSize: 16,
          lineHeight: 24,
          letterSpacing: 0,
        },
        "user",
      );
    });
  };

  return (
    <>
      <ul className="tk-styles" aria-label={t("tabs.text")}>
        {styles.map((style) => (
          <TextStyleCard key={style.id} style={style} />
        ))}
      </ul>
      {styles.length === 0 ? <p className="tk-none">{t("styles.text.none")}</p> : null}
      {readOnly ? null : (
        <Row as="button" icon="plus" className="tk-addrow" onClick={create}>
          <RowLabel>{t("styles.text.create")}</RowLabel>
        </Row>
      )}
    </>
  );
}
