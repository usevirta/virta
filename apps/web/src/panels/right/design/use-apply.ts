import { useCallback } from "react";
import { useT } from "../../../i18n/hooks";
import { useToast } from "../../../ui";
import { keepImportant } from "./layout-mapping";
import type { ApplyResult, VisualEdit } from "../../../editor/visual/apply";
import type { VisualElement } from "../../../editor/visual/useSelectedElement";

/** Rejections caused by what the user entered, as opposed to the state of the page source. */
const INVALID_INPUT: ReadonlySet<string> = new Set([
  "invalid-property",
  "invalid-value",
  "invalid-argument",
]);

/**
 * `element.apply` for a panel, telling the user when nothing was written: without the lock, or
 * when the edit was rejected (an invalid value or name, a source that cannot be edited safely).
 * A style edit keeps the `!important` of the declarations it replaces (`keepImportant`).
 */
export function useApply(element: VisualElement): (edit: VisualEdit) => ApplyResult {
  const t = useT("common");
  const toast = useToast();
  const { apply, declarations } = element;
  return useCallback(
    (edit: VisualEdit) => {
      const result = apply(
        edit.type === "style"
          ? { type: "style", decls: keepImportant(edit.decls, declarations ?? {}) }
          : edit,
      );
      if (result.status === "locked") {
        toast({ message: t("design.apply.locked"), icon: "lock" });
      } else if (result.status === "rejected") {
        const invalid = INVALID_INPUT.has(result.code);
        toast({
          message: invalid ? t("design.apply.invalid") : t("design.apply.failed"),
          icon: "warning",
        });
      }
      return result;
    },
    [apply, declarations, toast, t],
  );
}
