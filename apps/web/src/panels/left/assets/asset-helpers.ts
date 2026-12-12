import { useFormat, useT } from "../../../i18n/hooks";
import { useToast, type IconName } from "../../../ui";
import type { AssetKind } from "./assets-api";

/** Kind filters of the list; scripts and styles share one. */
export const KIND_FILTERS = ["all", "image", "icon", "font", "video", "file", "code"] as const;
export type KindFilter = (typeof KIND_FILTERS)[number];

export function filterOf(kind: AssetKind): Exclude<KindFilter, "all"> {
  return kind === "script" || kind === "style" ? "code" : kind;
}

export const KIND_ICON: Readonly<Record<AssetKind, IconName>> = {
  image: "image",
  icon: "star",
  font: "type",
  video: "play",
  file: "page",
  script: "code",
  style: "code",
};

/** Byte sizes in the active locale: 812 B, 421 kB, 1.8 MB. */
export function useBytes(): (bytes: number) => string {
  const format = useFormat();
  return (bytes) => {
    if (bytes < 1024) return format.number(bytes, { style: "unit", unit: "byte" });
    if (bytes < 1024 * 1024) {
      return format.number(Math.round(bytes / 1024), { style: "unit", unit: "kilobyte" });
    }
    return format.number(bytes / (1024 * 1024), {
      style: "unit",
      unit: "megabyte",
      maximumFractionDigits: 1,
    });
  };
}

/** Copies an `asset://` reference and says so. */
export function useCopyReference(): (reference: string) => void {
  const t = useT("common");
  const toast = useToast();
  return (reference) => {
    navigator.clipboard.writeText(reference).then(
      () => {
        toast({ message: t("assets.copied", { ref: reference }), icon: "check" });
      },
      () => {
        toast({ message: t("assets.copyFailed"), icon: "warning" });
      },
    );
  };
}
