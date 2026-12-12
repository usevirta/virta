import { useState } from "react";
import { useT } from "../../../i18n/hooks";
import { Button, Grid, Icon, Section } from "../../../ui";
import { defineDesignSection, type DesignSectionProps } from "./design-sections";
import { plainDeclarations } from "./layout-mapping";
import {
  linkedDecls,
  readBox,
  sideDecls,
  SIDES,
  type BoxKind,
  type SpacingDecls,
} from "./spacing-mapping";
import { TokenField } from "./TokenField";
import { useApply } from "./use-apply";

type BoxProps = DesignSectionProps & {
  kind: BoxKind;
  write: (decls: SpacingDecls) => void;
};

/** Padding or margin: one value for every side (linked) or one per side. */
function SpacingBox({ element, kind, write }: BoxProps) {
  const t = useT("common");
  const declared = plainDeclarations(element.declarations ?? {});
  const computed = element.computed?.styles ?? {};
  const box = readBox(kind, declared, computed);
  // Side by side first, as the mock shows the box; the link button switches to one value.
  const [linked, setLinked] = useState(false);
  const disabled = !element.editable;
  const name = kind === "padding" ? t("design.spacing.padding") : t("design.spacing.margin");
  // Padding cannot be negative; a negative margin pulls the element.
  const min = kind === "padding" ? 0 : Number.NEGATIVE_INFINITY;
  const sides = [
    { short: t("design.spacing.topShort"), label: t("design.spacing.top") },
    { short: t("design.spacing.rightShort"), label: t("design.spacing.right") },
    { short: t("design.spacing.bottomShort"), label: t("design.spacing.bottom") },
    { short: t("design.spacing.leftShort"), label: t("design.spacing.left") },
  ];
  return (
    <div className="vd-box">
      <div className="vd-box__head">
        <span className="vd-box__label">{name}</span>
        <Button
          icon
          variant="ghost"
          size="sm"
          active={linked}
          aria-label={t("design.spacing.linked", { box: name })}
          tip={linked ? t("design.spacing.unlinkTip") : t("design.spacing.linkTip")}
          onClick={() => {
            setLinked(!linked);
          }}
        >
          <Icon name="link" size="sm" />
        </Button>
      </div>
      {linked ? (
        <TokenField
          className="vd-box__all"
          scope="spacing"
          bindLabel={t("design.token.bind", { name })}
          scrub
          min={min}
          pre={<Icon name={kind} size="sm" />}
          label={name}
          value={box.linked ? box.sides[0] : ""}
          disabled={disabled}
          onCommit={(next) => {
            write(linkedDecls(kind, next));
          }}
        />
      ) : (
        <Grid columns={4}>
          {SIDES.map((side, index) => (
            <TokenField
              key={side}
              scope="spacing"
              bindLabel={t("design.token.bind", {
                name: t("design.spacing.side", { box: name, side: sides[index]?.label }),
              })}
              scrub
              min={min}
              pre={sides[index]?.short}
              label={t("design.spacing.side", { box: name, side: sides[index]?.label })}
              value={box.sides[index] ?? ""}
              disabled={disabled}
              onCommit={(next) => {
                write(sideDecls(kind, side, next, declared, computed));
              }}
            />
          ))}
        </Grid>
      )}
    </div>
  );
}

/**
 * Spacing (04 · Visual editor, mock `elementPanel` section Spacing, `.ed-box`): padding and
 * margin, linked (shorthand) or per side (longhands), with drag-to-scrub prefixes. The frame
 * shows both around the selected element (`SpacingOverlay`).
 */
export function SpacingPanel({ element }: DesignSectionProps) {
  const t = useT("common");
  const apply = useApply(element);
  const write = (decls: SpacingDecls) => {
    apply({ type: "style", decls });
  };
  return (
    <Section
      className="vd-sec"
      data-testid="design-spacing"
      aria-label={t("design.spacing.title")}
      title={
        <span className="vd-sec__title">
          <Icon name="padding" size="sm" />
          {t("design.spacing.title")}
        </span>
      }
    >
      <SpacingBox element={element} kind="padding" write={write} />
      <SpacingBox element={element} kind="margin" write={write} />
    </Section>
  );
}

defineDesignSection({ id: "spacing", order: 50, component: SpacingPanel });
