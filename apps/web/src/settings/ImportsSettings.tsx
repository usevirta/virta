import { removeImport, readImports } from "@virta/schema/ops";
import { useYValue } from "../collab/useYValue";
import { IMPORTS_PANEL, type ImportsParams } from "../features/imports/imports-panel";
import { useT } from "../i18n/hooks";
import { useBytes } from "../panels/left/assets/asset-helpers";
import { useAssetsSnapshot, useProjectAssets } from "../panels/left/assets/assets-store";
import { openPanel } from "../shell/panels/registry";
import { Badge, Button, Icon, Text, type IconName } from "../ui";
import type { ProjectDocAccessor } from "@virta/schema";

type Props = { project: ProjectDocAccessor; readOnly: boolean };

const KIND_ICON: Record<string, IconName> = {
  css: "design",
  esm: "component",
  git: "git",
  tailwind: "wand",
};

const sameJson = <T,>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Settings · Imports (mock workspace.js, "Imports & Tailwind"): the external code every page of
 * the project loads, at a glance. Adding and configuring happen in the imports dialog.
 */
export function ImportsSettings({ project, readOnly }: Props) {
  const t = useT("common");
  const bytes = useBytes();
  const snapshot = useAssetsSnapshot(useProjectAssets());
  const imports = useYValue(project.imports.y, () => readImports(project), sameJson) ?? [];
  const manage = (params: ImportsParams) => {
    openPanel(IMPORTS_PANEL, params);
  };
  return (
    <>
      <div className="ws-sh">
        <h3 className="v-h2">{t("settings.imports.title")}</h3>
        <p className="v-muted">{t("settings.imports.body")}</p>
      </div>
      <div className="ws-sec__row">
        <h4 className="ws-sec__t">
          {t("settings.imports.heading")}
          <span className="v-faint v-num">{imports.length}</span>
        </h4>
        <Button
          size="sm"
          onClick={() => {
            manage({});
          }}
        >
          <Icon name="external" />
          {t("settings.imports.manage")}
        </Button>
      </div>
      {imports.length === 0 ? (
        <p className="v-muted ws-none">{t("settings.imports.empty")}</p>
      ) : (
        <ul className="ws-imps">
          {imports.map(({ id, entry }) => {
            const asset =
              "assetId" in entry
                ? snapshot.assets.find((each) => each.id === entry.assetId)
                : undefined;
            const name =
              ("name" in entry ? entry.name : undefined) ??
              asset?.name ??
              ("repo" in entry ? entry.repo : t(`settings.imports.${entry.kind}`));
            const info =
              entry.kind === "esm"
                ? t("settings.imports.registers", { count: entry.registers.length })
                : entry.kind === "css" && asset
                  ? `${bytes(asset.size)} · ${t("settings.imports.asset")}`
                  : "";
            const loaded =
              entry.kind !== "css" && entry.kind !== "esm"
                ? null
                : !entry.sha256
                  ? t("settings.imports.unpinned")
                  : entry.enabled === false
                    ? t("settings.imports.disabled")
                    : null;
            return (
              <li key={id}>
                <span className="ws-imps__ic">
                  <Icon name={KIND_ICON[entry.kind] ?? "download"} />
                </span>
                <div className="ws-imps__t">
                  <div className="ws-imps__n v-ellipsis">{name}</div>
                  <Text variant="micro" className="v-ellipsis">
                    {[info, loaded].filter(Boolean).join(" · ")}
                  </Text>
                </div>
                <Badge>{t(`settings.imports.${entry.kind}`)}</Badge>
                <Button
                  variant="ghost"
                  size="sm"
                  icon
                  disabled={readOnly}
                  aria-label={t("imports.remove", { name })}
                  tip={t("settings.imports.remove")}
                  onClick={() => {
                    removeImport(project, id);
                  }}
                >
                  <Icon name="close" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
