import {
  currentStyleClass,
  styleClasses,
  withStyleClass,
  type StylePrefix,
} from "../../../editor/visual/style-classes";
import { Select } from "../../../ui";
import { useApply } from "./use-apply";
import type { VisualElement } from "../../../editor/visual/useSelectedElement";

const CLASS_ATTRIBUTE = "class";

type Props<T> = {
  element: VisualElement;
  /** `ts-` for text styles, `fx-` for effect styles. */
  prefix: StylePrefix;
  styles: Readonly<Record<string, T>>;
  /** Accessible name of the select. */
  label: string;
  /** The option for no style. */
  none: string;
  option: (style: T) => string;
};

/**
 * Text or effect style of the selected element (mock `data-textstyle`, `data-shadow` selects): a
 * project style applies as its class (`.ts-<name>`, `.fx-<name>`), replacing every class of the
 * same kind on the element, those of deleted styles included. Hidden while the project has no
 * such style and the element no such class.
 */
export function StyleSelect<T extends { id: string; name: string }>({
  element,
  prefix,
  styles,
  label,
  none,
  option,
}: Props<T>) {
  const apply = useApply(element);
  const classes = styleClasses(styles, prefix);
  const attribute =
    element.written?.attributes.find((attr) => attr.name === CLASS_ATTRIBUTE)?.value ?? "";
  const current = currentStyleClass(attribute, prefix);
  // A class left by a deleted or renamed style shows as it is, so it can be replaced or removed.
  const stale = current !== "" && !classes.some((entry) => entry.className === current);
  if (classes.length === 0 && !stale) return null;
  return (
    <Select
      size="sm"
      aria-label={label}
      value={current}
      disabled={!element.editable || element.written === null}
      onChange={(event) => {
        const next = withStyleClass(attribute, prefix, event.currentTarget.value);
        apply({ type: "attribute", name: CLASS_ATTRIBUTE, value: next === "" ? null : next });
      }}
    >
      <option value="">{none}</option>
      {stale ? <option value={current}>{current}</option> : null}
      {classes.map(({ style, className }) => (
        <option key={style.id} value={className}>
          {option(style)}
        </option>
      ))}
    </Select>
  );
}
