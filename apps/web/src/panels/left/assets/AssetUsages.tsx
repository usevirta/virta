import {
  COMPONENT_EDITOR,
  type ComponentEditorParams,
} from "../../../features/components/editor/ComponentEditor";
import { useT } from "../../../i18n/hooks";
import { openPanel } from "../../../shell/panels/registry";
import { Badge, Button, EmptyState, List, Row, RowEnd, RowMeta, Icon } from "../../../ui";
import { useLeftPanel } from "../left-context";
import { useAssetsSnapshot, type ProjectAssets } from "./assets-store";
import type { AssetUsage } from "./assets-api";
import type { IconName } from "../../../ui";
import type { ComponentId } from "@virta/schema";

const USAGE_ICON: Readonly<Record<AssetUsage["kind"], IconName>> = {
  page: "page",
  component: "component",
  image: "image",
  iconSet: "star",
};

function usageKey(usage: AssetUsage): string {
  switch (usage.kind) {
    case "page":
      return `page:${usage.pageId}`;
    case "component":
      return `component:${usage.componentId}`;
    case "image":
      return `image:${usage.nodeId}`;
    case "iconSet":
      return `iconSet:${usage.iconSetId}`;
  }
}

/**
 * Where one asset is used (mock `assets.panel`, Where used tab): pages, components, image nodes
 * and icon sets, read from the server's scan of the project. A page row shows its frame on the
 * board, an image row its node, a component row opens the component editor.
 */
export function AssetUsages({
  assets,
  assetId,
  failed,
  onRetry,
  onNavigate,
}: {
  assets: ProjectAssets;
  assetId: string;
  /** The last read of the usages failed. */
  failed: boolean;
  onRetry: () => void;
  /** Called after a row navigated (the drawer closes to show the board). */
  onNavigate?: () => void;
}) {
  const t = useT("common");
  const left = useLeftPanel();
  const snapshot = useAssetsSnapshot(assets);
  if (snapshot.usages === null) {
    return failed ? (
      <EmptyState
        icon="warning"
        title={t("assets.usages.failed")}
        action={
          <Button size="sm" onClick={onRetry}>
            {t("assets.retry")}
          </Button>
        }
      />
    ) : (
      <div className="as-loading" role="status" aria-label={t("assets.usages.loading")} />
    );
  }
  const usages = snapshot.usages[assetId] ?? [];
  if (usages.length === 0) {
    return (
      <EmptyState icon="link" title={t("assets.usages.empty.title")}>
        {t("assets.usages.empty.body")}
      </EmptyState>
    );
  }

  const reveal = left?.reveal;
  const navigate = (usage: AssetUsage): (() => void) | null => {
    switch (usage.kind) {
      case "page": {
        const frame = usage.frame;
        return frame && reveal ? () => reveal(frame) : null;
      }
      case "image":
        return reveal ? () => reveal({ boardId: usage.boardId, nodeId: usage.nodeId }) : null;
      case "component":
        return () => {
          openPanel(COMPONENT_EDITOR, {
            componentId: usage.componentId as ComponentId,
          } satisfies ComponentEditorParams);
        };
      case "iconSet":
        return null;
    }
  };
  const label = (usage: AssetUsage) =>
    usage.kind === "image" ? t("assets.usages.image", { board: usage.boardName }) : usage.name;
  const kindLabel = (kind: AssetUsage["kind"]) =>
    ({
      page: t("assets.usages.kind.page"),
      component: t("assets.usages.kind.component"),
      image: t("assets.usages.kind.image"),
      iconSet: t("assets.usages.kind.iconSet"),
    })[kind];

  return (
    <section className="as-sec" aria-label={t("assets.usages.title", { count: usages.length })}>
      <h3 className="as-h">{t("assets.usages.title", { count: usages.length })}</h3>
      <List className="as-usage">
        {usages.map((usage) => {
          const go = navigate(usage);
          const aliases = usage.via.filter((via) => via.startsWith("@"));
          const offBoard = usage.kind === "page" && usage.frame === null;
          return (
            <Row
              key={usageKey(usage)}
              as="button"
              className="as-urow"
              icon={USAGE_ICON[usage.kind]}
              disabled={go === null}
              onClick={() => {
                if (!go) return;
                go();
                onNavigate?.();
              }}
            >
              <span className="v-row__label v-ellipsis">{label(usage)}</span>
              {aliases.length > 0 ? (
                <RowMeta className="v-mono">{aliases.join(" ")}</RowMeta>
              ) : null}
              {offBoard ? <RowMeta>{t("assets.usages.notOnBoard")}</RowMeta> : null}
              <Badge>{kindLabel(usage.kind)}</Badge>
              <RowEnd>{go === null ? null : <Icon name="chevR" />}</RowEnd>
            </Row>
          );
        })}
      </List>
      <p className="v-micro as-usagefoot">{t("assets.usages.foot")}</p>
    </section>
  );
}
