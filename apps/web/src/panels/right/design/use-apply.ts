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

/** Tells the user why an edit wrote nothing: no lock, or rejected (see `useApply`). */
function useReport(): (result: ApplyResult) => ApplyResult {
  const t = useT("common");
  const toast = useToast();
  return useCallback(
    (result: ApplyResult) => {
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
    [toast, t],
  );
}

/**
 * `element.apply` for a panel, telling the user when nothing was written: without the lock, or
 * when the edit was rejected (an invalid value or name, a source that cannot be edited safely).
 * A style edit keeps the `!important` of the declarations it replaces (`keepImportant`).
 */
export function useApply(element: VisualElement): (edit: VisualEdit) => ApplyResult {
  const report = useReport();
  const { apply, declarations } = element;
  return useCallback(
    (edit: VisualEdit) =>
      report(
        apply(
          edit.type === "style"
            ? { type: "style", decls: keepImportant(edit.decls, declarations ?? {}) }
            : edit,
        ),
      ),
    [apply, declarations, report],
  );
}

/** `element.applyTo` for a panel, reporting like `useApply` (no `!important` handling). */
export function useApplyTo(element: VisualElement): (vid: string, edit: VisualEdit) => ApplyResult {
  const report = useReport();
  const { applyTo } = element;
  return useCallback(
    (vid: string, edit: VisualEdit) => report(applyTo(vid, edit)),
    [applyTo, report],
  );
}
