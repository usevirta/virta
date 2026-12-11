import { useCallback } from "react";
import { useT } from "../../../i18n/hooks";
import { useToast } from "../../../ui";
import type { ComponentResult } from "@virta/schema";

/**
 * Reports a refused component edit (a name in use, content the schema refuses...) with a toast;
 * returns whether the edit was applied.
 */
export function useComponentEdit() {
  const t = useT("common");
  const toast = useToast();
  return useCallback(
    (result: ComponentResult): boolean => {
      if (result.ok) return true;
      toast({ message: t(`components.editor.errors.${result.error}`), icon: "warning" });
      return false;
    },
    [t, toast],
  );
}
