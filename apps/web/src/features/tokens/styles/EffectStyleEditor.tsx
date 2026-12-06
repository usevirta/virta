import { createEffectStyle, deleteEffectStyle, slugify, updateEffectStyle } from "@virta/tokens";
import { useEffect, useMemo, useRef } from "react";
import { useT } from "../../../i18n/hooks";
import { Button, Field, Icon, Menu, Row, RowLabel, Select } from "../../../ui";
import { useEditor } from "../editor-context";
import { BindableField } from "./BindableField";
import {
  defaultEffect,
  EFFECT_COLOR_BINDING,
  EFFECT_TYPES,
  effectPreviewCss,
  freshStyleName,
  INVALID,
  moveItem,
  parseColor,
  parseNumber,
  sortedStyles,
  type EffectType,
} from "./style-model";
import { StyleCard } from "./StyleCard";
import type { Bindable, Effect, EffectStyle } from "@virta/schema";

type ShadowKey = "x" | "y" | "blur" | "spread";
const SHADOW_KEYS: readonly ShadowKey[] = ["x", "y", "blur", "spread"];

type RowProps = {
  style: EffectStyle;
  effect: Effect;
  position: number;
  onChange: (next: Effect) => void;
  onMove: (to: number, direction: "up" | "down") => void;
  onRemove: () => void;
};

function EffectRow({ style, effect, position, onChange, onMove, onRemove }: RowProps) {
  const t = useT("tokens");
  const { readOnly, fail } = useEditor();
  const label = (field: string) =>
    t("styles.effectField", { field, n: position + 1, style: style.name });
  const last = style.effects.length - 1;

  const number = (key: ShadowKey | "radius", current: number) => (
    <Field
      key={`${key}-${current}`}
      pre={t(`styles.effects.pre.${key}`)}
      aria-label={label(t(`styles.effects.${key}`))}
      defaultValue={String(current)}
      readOnly={readOnly}
      inputMode="decimal"
      onBlur={(event) => {
        if (event.target.value === String(current)) return;
        const value = parseNumber(event.target.value);
        if (value === undefined) {
          event.target.value = String(current);
          fail(INVALID.number);
          return;
        }
        onChange({ ...effect, [key]: value });
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );

  return (
    <li className="tk-fxrow">
      <Select
        size="sm"
        aria-label={label(t("styles.effects.type"))}
        value={effect.type}
        disabled={readOnly}
        onChange={(event) => {
          const type = event.target.value as EffectType;
          // Switching between shadows keeps the geometry and the color.
          const keep = "color" in effect && (type === "drop-shadow" || type === "inner-shadow");
          onChange(keep ? { ...effect, type } : defaultEffect(type));
        }}
      >
        {EFFECT_TYPES.map((type) => (
          <option key={type} value={type}>
            {t(`styles.effects.types.${type}`)}
          </option>
        ))}
      </Select>
      {"radius" in effect ? (
        number("radius", effect.radius)
      ) : (
        <>
          {SHADOW_KEYS.map((key) => (
            <span key={key}>{number(key, effect[key])}</span>
          ))}
          <BindableField
            label={label(t("styles.effects.color"))}
            value={effect.color}
            binding={EFFECT_COLOR_BINDING}
            parse={parseColor}
            invalidKey={INVALID.color}
            color
            onChange={(next) => {
              onChange({ ...effect, color: next as Bindable<string> });
            }}
          />
        </>
      )}
      {readOnly ? null : (
        <span className="tk-fxrow__end">
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={label(t("styles.effects.moveUp"))}
            data-move={`${position}:up`}
            disabled={position === 0}
            onClick={() => {
              onMove(position - 1, "up");
            }}
          >
            <Icon name="arrowUp" size="sm" />
          </Button>
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={label(t("styles.effects.moveDown"))}
            data-move={`${position}:down`}
            disabled={position === last}
            onClick={() => {
              onMove(position + 1, "down");
            }}
          >
            <Icon name="arrowDown" size="sm" />
          </Button>
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={label(t("styles.effects.remove"))}
            onClick={onRemove}
          >
            <Icon name="close" size="sm" />
          </Button>
        </span>
      )}
    </li>
  );
}

function EffectStyleCard({ style }: { style: EffectStyle }) {
  const t = useT("tokens");
  const { project, index, run, readOnly } = useEditor();
  const css = useMemo(() => effectPreviewCss(style, index), [style, index]);
  const write = (change: Partial<Omit<EffectStyle, "id">>) => {
    run(() => {
      updateEffectStyle(project, style.id, change, "user");
    });
  };
  // Effects have no id, so a row keeps its position; after a move the focus follows the moved row.
  const list = useRef<HTMLUListElement>(null);
  const focusAfterMove = useRef<{ to: number; direction: string } | null>(null);
  useEffect(() => {
    const target = focusAfterMove.current;
    focusAfterMove.current = null;
    if (!target || !list.current) return;
    const buttons = list.current.querySelectorAll<HTMLButtonElement>(
      `[data-move^="${target.to}:"]:not(:disabled)`,
    );
    const same = [...buttons].find((button) => button.dataset["move"]?.endsWith(target.direction));
    (same ?? buttons[0])?.focus();
  }, [style.effects]);
  const setEffects = (effects: Effect[]) => {
    write({ effects });
  };

  return (
    <StyleCard
      name={style.name}
      cssName={`--fx-${slugify(style.name)}`}
      preview={
        <span
          className="tk-fxprev__box"
          style={{
            boxShadow: css.boxShadow,
            filter: css.filter,
            backdropFilter: css.backdropFilter,
          }}
        />
      }
      onRename={(name) => {
        write({ name });
      }}
      onDelete={() => {
        run(() => {
          deleteEffectStyle(project, style.id, "user");
        });
      }}
    >
      <ul className="tk-fx" ref={list} aria-label={t("styles.effects.list", { style: style.name })}>
        {style.effects.map((effect, position) => (
          // Effects have no id; the list is edited in place, so the position is the identity.
          <EffectRow
            key={position}
            style={style}
            effect={effect}
            position={position}
            onChange={(next) => {
              setEffects(style.effects.map((item, at) => (at === position ? next : item)));
            }}
            onMove={(to, direction) => {
              focusAfterMove.current = { to, direction };
              setEffects(moveItem(style.effects, position, to));
            }}
            onRemove={() => {
              setEffects(style.effects.filter((_, at) => at !== position));
            }}
          />
        ))}
      </ul>
      {readOnly ? null : (
        <Menu
          aria-label={t("styles.effects.add", { style: style.name })}
          placement="bottom-start"
          trigger={
            <Button
              size="sm"
              variant="ghost"
              aria-label={t("styles.effects.add", { style: style.name })}
            >
              <Icon name="plus" />
              {t("styles.effects.addShort")}
            </Button>
          }
          items={EFFECT_TYPES.map((type) => ({
            label: t(`styles.effects.types.${type}`),
            onSelect: () => {
              setEffects([...style.effects, defaultEffect(type)]);
            },
          }))}
        />
      )}
    </StyleCard>
  );
}

/** Effect styles: shadows and blurs per style, each effect editable, removable and reorderable. */
export function EffectStyleEditor() {
  const t = useT("tokens");
  const { project, tokens, readOnly, run } = useEditor();
  const styles = useMemo(() => sortedStyles(tokens.effectStyles), [tokens.effectStyles]);

  const create = () => {
    const name = freshStyleName(
      t("styles.effects.newName"),
      styles.map((style) => style.name),
    );
    run(() => {
      createEffectStyle(project, { name, effects: [defaultEffect("drop-shadow")] }, "user");
    });
  };

  return (
    <>
      <ul className="tk-styles tk-styles--fx" aria-label={t("tabs.effects")}>
        {styles.map((style) => (
          <EffectStyleCard key={style.id} style={style} />
        ))}
      </ul>
      {styles.length === 0 ? <p className="tk-none">{t("styles.effects.none")}</p> : null}
      {readOnly ? null : (
        <Row as="button" icon="plus" className="tk-addrow" onClick={create}>
          <RowLabel>{t("styles.effects.create")}</RowLabel>
        </Row>
      )}
    </>
  );
}
