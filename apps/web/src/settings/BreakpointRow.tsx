import { useEffect, useRef, useState } from "react";
import {
  BREAKPOINT_NAME_MAX,
  type BreakpointError,
  type BreakpointPatch,
} from "../doc/breakpoint-ops";
import { useT } from "../i18n/hooks";
import { NumberField } from "../panels/right/NumberField";
import { Button, cx, Icon, Input } from "../ui";
import type { Breakpoint } from "@virta/schema";

type Props = {
  breakpoint: Breakpoint;
  isDefault: boolean;
  /** The last breakpoint cannot be removed. */
  onlyOne: boolean;
  readOnly: boolean;
  error: BreakpointError | undefined;
  /** Focus and select the name (a breakpoint that was just added). */
  focusName: boolean;
  onChange: (patch: BreakpointPatch) => void;
  onDefault: () => void;
  onRemove: () => void;
};

/** One breakpoint of the project: name, width, optional height, default marker and remove. */
export function BreakpointRow({
  breakpoint,
  isDefault,
  onlyOne,
  readOnly,
  error,
  focusName,
  onChange,
  onDefault,
  onRemove,
}: Props) {
  const t = useT("common");
  const nameRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);

  useEffect(() => {
    if (!focusName) return;
    nameRef.current?.focus();
    nameRef.current?.select();
  }, [focusName]);

  const commitName = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== breakpoint.name) onChange({ name: draft });
  };

  return (
    <div className={cx("bp-row", error && "is-error")} role="group" aria-label={breakpoint.name}>
      <Input
        ref={nameRef}
        size="sm"
        aria-label={t("settings.breakpoints.name")}
        aria-invalid={error === "name_empty" || error === "name_taken" || undefined}
        maxLength={BREAKPOINT_NAME_MAX}
        disabled={readOnly}
        value={draft ?? breakpoint.name}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={commitName}
        onKeyDown={(event) => {
          if (event.key === "Enter") commitName();
          else if (event.key === "Escape" && draft !== null) {
            event.stopPropagation();
            setDraft(null);
          }
        }}
      />
      <NumberField
        px
        label={t("settings.breakpoints.width")}
        value={breakpoint.width}
        disabled={readOnly}
        invalid={error === "width_range"}
        onCommit={(width) => {
          if (width !== null) onChange({ width });
        }}
      />
      <NumberField
        px
        label={t("settings.breakpoints.height")}
        value={breakpoint.height ?? null}
        placeholder={t("settings.breakpoints.auto")}
        disabled={readOnly}
        invalid={error === "height_range"}
        onCommit={(height) => {
          onChange({ height });
        }}
      />
      <Button
        icon
        variant="ghost"
        size="sm"
        aria-pressed={isDefault}
        aria-label={
          isDefault ? t("settings.breakpoints.isDefault") : t("settings.breakpoints.makeDefault")
        }
        tip={
          isDefault ? t("settings.breakpoints.isDefault") : t("settings.breakpoints.makeDefault")
        }
        className={cx("bp-def", isDefault && "is-on")}
        disabled={readOnly || isDefault}
        onClick={onDefault}
      >
        <Icon name="star" />
      </Button>
      <Button
        icon
        variant="ghost"
        size="sm"
        aria-label={t("settings.breakpoints.remove")}
        disabled={readOnly || isDefault || onlyOne}
        onClick={onRemove}
      >
        <Icon name="trash" />
      </Button>
      {error ? (
        <p className="bp-err" role="alert">
          <Icon name="warning" size="sm" />
          {t(`settings.breakpoints.errors.${error}`)}
        </p>
      ) : null}
    </div>
  );
}
