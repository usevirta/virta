import { useT } from "../i18n/hooks";
import { isApiError } from "./api-client";

/**
 * Translates an error through the `errors` namespace. Accepts a thrown value or an error code;
 * anything unrecognised reads as `internal`.
 */
export function useErrorMessage(): (error: unknown) => string {
  const t = useT("errors");
  return (error) => {
    const code = typeof error === "string" ? error : isApiError(error) ? error.code : "internal";
    return t(code);
  };
}
