import { useT } from "../../../i18n/hooks";
import { Checkbox, Field, Grid, Icon, Section, Segmented, Stack, Tooltip } from "../../../ui";
import { defineDesignSection, type DesignSectionProps } from "./design-sections";
import {
  alignDecls,
  columnsDecls,
  directionDecls,
  displayDecls,
  gapDecls,
  readLayout,
  rowGapDecls,
  rowsDecls,
  spaceBetweenDecls,
  wrapDecls,
  type AxisPosition,
  type LayoutDecls,
  type LayoutDirection,
  type LayoutDisplay,
  type LayoutState,
} from "./layout-mapping";
import { useApply } from "./use-apply";
import { useDraft } from "./use-draft";
import type { SegmentedOption } from "../../../ui";
import type { ReactNode } from "react";

const POSITIONS: readonly AxisPosition[] = [0, 1, 2];

/** A numeric layout field (gap, tracks), written on commit. */
function LayoutField({
  pre,
  label,
  value,
  disabled,
  onCommit,
}: {
  pre: ReactNode;
  label: string;
  value: string;
  disabled: boolean;
  onCommit: (next: string) => void;
}) {
  const draft = useDraft(value, onCommit, disabled);
  return (
    <Tooltip content={label}>
      <Field pre={pre} aria-label={label} {...draft} />
    </Tooltip>
  );
}

/** The 3×3 alignment matrix (mock `.ed-align`): where children sit in the container. */
function AlignMatrix({
  state,
  disabled,
  onPick,
}: {
  state: LayoutState;
  disabled: boolean;
  onPick: (cell: { x: AxisPosition; y: AxisPosition }) => void;
}) {
  const t = useT("common");
  const vertical = [t("design.layout.top"), t("design.layout.middle"), t("design.layout.bottom")];
  const horizontal = [t("design.layout.left"), t("design.layout.center"), t("design.layout.right")];
  return (
    <div
      className="vd-align"
      data-dir={state.direction}
      role="group"
      aria-label={t("design.layout.align")}
    >
      {POSITIONS.map((y) =>
        POSITIONS.map((x) => {
          const active = state.align.x === x && state.align.y === y;
          return (
            <button
              key={`${x}${y}`}
              type="button"
              className={active ? "is-active" : undefined}
              aria-pressed={active}
              aria-label={t("design.layout.alignTo", {
                vertical: vertical[y],
                horizontal: horizontal[x],
              })}
              disabled={disabled}
              onClick={() => {
                onPick({ x, y });
              }}
            >
              <i />
            </button>
          );
        }),
      )}
    </div>
  );
}

/**
 * Layout (04 · Visual editor, mock `elementPanel` section Layout): display, and for auto layout
 * (flex) direction, gap, wrap, space-between and the alignment matrix; for grid the column and
 * row tracks and gaps. Writes `managedCss` for the active breakpoint (`layout-mapping`).
 */
export function LayoutPanel({ element }: DesignSectionProps) {
  const t = useT("common");
  const apply = useApply(element);
  const declared = element.declarations ?? {};
  const computed = element.computed?.styles ?? {};
  const state = readLayout({ ...computed, ...declared });
  const disabled = !element.editable;
  const write = (decls: LayoutDecls) => {
    apply({ type: "style", decls });
  };
  const gapIcon = <Icon name="gap" size="sm" />;
  const displays: SegmentedOption<LayoutDisplay>[] = [
    { value: "block", icon: "layoutBlock", label: t("design.layout.block"), iconOnly: true },
    { value: "flex", icon: "layoutRow", label: t("design.layout.flex"), iconOnly: true },
    { value: "grid", icon: "layoutGrid", label: t("design.layout.grid"), iconOnly: true },
    { value: "none", icon: "eyeOff", label: t("design.layout.none"), iconOnly: true },
  ];
  const directions: SegmentedOption<LayoutDirection>[] = [
    { value: "row", icon: "arrowRight", label: t("design.layout.horizontal"), iconOnly: true },
    { value: "column", icon: "arrowDown", label: t("design.layout.vertical"), iconOnly: true },
  ];

  return (
    <Section
      className="vd-sec"
      data-testid="design-layout"
      aria-label={t("design.layout.title")}
      title={
        <span className="vd-sec__title">
          <Icon name="layoutRow" size="sm" />
          {t("design.layout.title")}
        </span>
      }
    >
      <Segmented
        block
        disabled={disabled}
        aria-label={t("design.layout.display")}
        value={state.display}
        options={displays}
        onValueChange={(display) => {
          write(displayDecls(display, declared["flex-direction"]));
        }}
      />
      {state.display === "flex" ? (
        <div className="vd-flex">
          <Stack className="vd-flex__controls">
            <Segmented
              block
              disabled={disabled}
              aria-label={t("design.layout.direction")}
              value={state.direction}
              options={directions}
              onValueChange={(direction) => {
                write(directionDecls(direction));
              }}
            />
            <LayoutField
              pre={gapIcon}
              label={t("design.layout.gap")}
              value={state.gap}
              disabled={disabled}
              onCommit={(next) => {
                write(gapDecls(next));
              }}
            />
            {state.wrap ? (
              <LayoutField
                pre={gapIcon}
                label={t("design.layout.rowGap")}
                value={state.rowGap}
                disabled={disabled}
                onCommit={(next) => {
                  write(rowGapDecls(next));
                }}
              />
            ) : null}
            <Checkbox
              className="vd-check"
              checked={state.wrap}
              disabled={disabled}
              onChange={(event) => {
                write(wrapDecls(event.currentTarget.checked));
              }}
            >
              {t("design.layout.wrap")}
            </Checkbox>
            <Checkbox
              className="vd-check"
              checked={state.spaceBetween}
              disabled={disabled}
              onChange={(event) => {
                write(spaceBetweenDecls(event.currentTarget.checked));
              }}
            >
              {t("design.layout.spaceBetween")}
            </Checkbox>
          </Stack>
          <AlignMatrix
            state={state}
            disabled={disabled}
            onPick={(cell) => {
              write(alignDecls(cell, state));
            }}
          />
        </div>
      ) : null}
      {state.display === "grid" ? (
        <Grid columns={2} className="vd-grid">
          <LayoutField
            pre={t("design.layout.columnsShort")}
            label={t("design.layout.columns")}
            value={state.columns}
            disabled={disabled}
            onCommit={(next) => {
              write(columnsDecls(next));
            }}
          />
          <LayoutField
            pre={t("design.layout.rowsShort")}
            label={t("design.layout.rows")}
            value={state.rows}
            disabled={disabled}
            onCommit={(next) => {
              write(rowsDecls(next));
            }}
          />
          <LayoutField
            pre={gapIcon}
            label={t("design.layout.gap")}
            value={state.gap}
            disabled={disabled}
            onCommit={(next) => {
              write(gapDecls(next));
            }}
          />
          <LayoutField
            pre={gapIcon}
            label={t("design.layout.rowGap")}
            value={state.rowGap}
            disabled={disabled}
            onCommit={(next) => {
              write(rowGapDecls(next));
            }}
          />
        </Grid>
      ) : null}
    </Section>
  );
}

defineDesignSection({ id: "layout", order: 30, component: LayoutPanel });
