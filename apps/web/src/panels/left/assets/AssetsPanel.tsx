import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useFontFaces } from "../../../features/fonts/FontsManager";
import { IconSetsManager } from "../../../features/icons/IconSetsManager";
import { useIconSets } from "../../../features/icons/use-icon-sets";
import { useFormat, useLocale, useT } from "../../../i18n/hooks";
import {
  closePanel,
  definePanel,
  openPanel,
  type PanelProps,
} from "../../../shell/panels/registry";
import {
  Badge,
  Button,
  cx,
  EmptyState,
  Icon,
  List,
  Row,
  RowEnd,
  RowMeta,
  Search,
  Segmented,
} from "../../../ui";
import { useLeftPanel } from "../left-context";
import {
  filterOf,
  KIND_FILTERS,
  KIND_ICON,
  useBytes,
  useCopyReference,
  type KindFilter,
} from "./asset-helpers";
import { AssetDetails } from "./AssetDetails";
import {
  aliasesOf,
  referenceOf,
  useAssetsSnapshot,
  useProjectAssets,
  usesOf,
  type AssetsSnapshot,
  type ProjectAssets,
} from "./assets-store";
import { AssetThumb } from "./AssetThumb";
import { ACCEPTED_EXTENSIONS } from "./upload-files";
import { UploadRows } from "./UploadRows";
import { useUpload } from "./useUpload";
import type { Asset } from "./assets-api";
import "./assets.css";

export const ASSETS_PANEL = "assets.panel";

/** The kinds the picker uploads, in the order their limits are listed. */
const LIMIT_KINDS = ["image", "font", "video", "file", "script", "style"] as const;

/** "Up to: images 20 MB, fonts 10 MB, ..."; null until the limits are known. */
function useLimitsText(snapshot: AssetsSnapshot): string | null {
  const t = useT("common");
  const bytes = useBytes();
  const { locale } = useLocale();
  const { limits } = snapshot;
  if (limits === null) return null;
  const list = new Intl.ListFormat(locale, { type: "unit" }).format(
    LIMIT_KINDS.map((kind) => t(`assets.limit.${kind}`, { size: bytes(limits[kind]) })),
  );
  return t("assets.limits", { list });
}

type View = "grid" | "list";

function matches(snapshot: AssetsSnapshot, asset: Asset, query: string): boolean {
  if (query === "") return true;
  if (asset.name.toLowerCase().includes(query)) return true;
  return aliasesOf(snapshot, asset.id).some((alias) => alias.toLowerCase().includes(query));
}

/**
 * Searching, filtering, uploading and listing the project's assets: the drawer's list and the
 * asset picker. `onOpen` is what choosing an asset does (details, or picking it).
 */
export function AssetBrowser({
  assets,
  onOpen,
  kinds = KIND_FILTERS,
  activeId = null,
  pulse = false,
  notice,
  manageSets = false,
  setId,
}: {
  assets: ProjectAssets;
  onOpen: (asset: Asset) => void;
  /** Filters offered; the first one is selected at start. */
  kinds?: readonly KindFilter[];
  activeId?: string | null;
  /** Draws attention to the drop zone (opened from an Upload button). */
  pulse?: boolean;
  notice?: ReactNode;
  manageSets?: boolean;
  setId?: string | undefined;
}) {
  const t = useT("common");
  const bytes = useBytes();
  const format = useFormat();
  const copy = useCopyReference();
  const snapshot = useAssetsSnapshot(assets);
  const { uploads, upload, dismiss, cancel, deduplicated, clearDeduplicated } = useUpload(assets);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KindFilter>(setId ? "icon" : (kinds[0] ?? "all"));
  const [view, setView] = useState<View>("grid");
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const project = useLeftPanel()?.project ?? null;
  const sets = useIconSets(manageSets ? project : null);
  const showingSets = manageSets && project !== null && kind === "icon";
  const offered = snapshot.assets.filter(
    (asset) => kinds.includes("all") || kinds.includes(filterOf(asset.kind)),
  );
  const count = (filter: KindFilter) =>
    filter === "all"
      ? offered.length
      : offered.filter((asset) => filterOf(asset.kind) === filter).length;
  const needle = query.trim().toLowerCase();
  const shown = offered.filter(
    (asset) =>
      (kind === "all" || filterOf(asset.kind) === kind) && matches(snapshot, asset, needle),
  );

  const limitsText = useLimitsText(snapshot);
  const start = (files: readonly File[]) => {
    if (!showingSets && files.length > 0 && assets.canEdit) void upload(files);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    start(Array.from(event.dataTransfer.files));
  };
  const meta = (asset: Asset) => {
    const parts = [bytes(asset.size)];
    const uses = usesOf(snapshot, asset.id);
    if (uses !== null) parts.push(t("assets.uses", { count: uses }));
    else if (asset.width !== null && asset.height !== null) {
      parts.push(
        t("assets.details.dimensions", {
          width: format.number(asset.width),
          height: format.number(asset.height),
        }),
      );
    }
    return parts.join(" · ");
  };

  let body: ReactNode;
  if (showingSets && project) {
    body = (
      <IconSetsManager
        project={project}
        sets={sets}
        assets={assets}
        query={needle}
        initialSet={setId}
      />
    );
  } else if (snapshot.status === "loading") {
    body = <div className="as-loading" role="status" aria-label={t("assets.loading")} />;
  } else if (snapshot.status === "error") {
    body = (
      <EmptyState
        icon="warning"
        title={t("assets.loadFailed")}
        action={
          <Button size="sm" onClick={() => void assets.reload()}>
            {t("assets.retry")}
          </Button>
        }
      />
    );
  } else if (shown.length === 0) {
    body =
      uploads.length > 0 ? null : (
        <EmptyState
          icon={offered.length === 0 ? "asset" : "search"}
          title={offered.length === 0 ? t("assets.empty.title") : t("assets.noMatch.title")}
        >
          {offered.length === 0 ? t("assets.empty.body") : t("assets.noMatch.body")}
        </EmptyState>
      );
  } else if (view === "grid") {
    body = (
      <div className="as-grid" role="list" aria-label={t("assets.title")}>
        {shown.map((asset) => (
          <button
            key={asset.id}
            type="button"
            role="listitem"
            className={cx("as-card", activeId === asset.id && "is-active")}
            onClick={() => {
              onOpen(asset);
            }}
          >
            <AssetThumb asset={asset} store={assets.thumbs} />
            <span className="as-card__name v-ellipsis">{asset.name}</span>
            <span className="as-card__meta v-ellipsis">{meta(asset)}</span>
            {asset.status === "pending" ? (
              <Badge tone="warning" className="as-card__badge">
                {t("assets.processing")}
              </Badge>
            ) : usesOf(snapshot, asset.id) === 0 ? (
              <Badge className="as-card__badge">{t("assets.unused")}</Badge>
            ) : null}
          </button>
        ))}
      </div>
    );
  } else {
    body = (
      <List className="as-list" role="list" aria-label={t("assets.title")}>
        {shown.map((asset) => {
          const reference = referenceOf(snapshot, asset.id);
          return (
            <Row key={asset.id} tall className="as-lrow" role="listitem">
              <button
                type="button"
                className="as-lrow__main"
                onClick={() => {
                  onOpen(asset);
                }}
              >
                <span className="as-lthumb">
                  <AssetThumb asset={asset} store={assets.thumbs} />
                </span>
                <span className="as-lmain">
                  <span className="as-lname v-ellipsis">{asset.name}</span>
                  <span className="v-micro v-ellipsis">{reference}</span>
                </span>
              </button>
              <RowMeta>
                {asset.status === "pending" ? (
                  <Badge tone="warning">{t("assets.processing")}</Badge>
                ) : (
                  bytes(asset.size)
                )}
              </RowMeta>
              <RowEnd>
                <Button
                  icon
                  variant="ghost"
                  size="sm"
                  aria-label={t("assets.copyRef")}
                  tip={t("assets.copyRef")}
                  onClick={() => {
                    copy(reference);
                  }}
                >
                  <Icon name="copy" />
                </Button>
              </RowEnd>
            </Row>
          );
        })}
      </List>
    );
  }

  return (
    <div
      className="as-root"
      onDragOver={(event) => {
        if (!assets.canEdit) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={onDrop}
    >
      <div className="as-top">
        <div className="as-toolbar">
          <Search
            label={t("assets.search")}
            placeholder={t("assets.search")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
          {!showingSets && (
            <Segmented
              aria-label={t("assets.view.label")}
              value={view}
              onValueChange={setView}
              options={[
                { value: "grid", label: t("assets.view.grid"), icon: "layoutGrid", iconOnly: true },
                { value: "list", label: t("assets.view.list"), icon: "menu", iconOnly: true },
              ]}
            />
          )}
          {assets.canEdit && !showingSets ? (
            <>
              <Button
                variant="primary"
                onClick={() => {
                  fileInput.current?.click();
                }}
              >
                <Icon name="upload" />
                {t("assets.upload")}
              </Button>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                accept={ACCEPTED_EXTENSIONS}
                data-testid="assets-file"
                onChange={(event) => {
                  start(Array.from(event.currentTarget.files ?? []));
                  event.currentTarget.value = "";
                }}
              />
            </>
          ) : null}
        </div>
        {kinds.length > 1 ? (
          <div className="as-chips" role="group" aria-label={t("assets.filter")}>
            {kinds.map((filter) => (
              <button
                key={filter}
                type="button"
                className={cx("as-chip", kind === filter && "is-active")}
                aria-pressed={kind === filter}
                onClick={() => {
                  setKind(filter);
                }}
              >
                {t(`assets.kinds.${filter}`)}
                <span>
                  {filter === "icon" && manageSets && project ? sets.length : count(filter)}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {notice}
      {assets.canEdit && !showingSets ? (
        <div className={cx("as-drop", over && "is-over", pulse && "is-pulse")}>
          <Icon name="upload" />
          <div>
            <b>{t("assets.drop.title")}</b>
            <span>{t("assets.drop.body")}</span>
            {limitsText === null ? null : <span className="as-drop__limits">{limitsText}</span>}
          </div>
        </div>
      ) : null}
      <div className="as-items">
        {deduplicated ? (
          <div className="as-notice as-notice--info" role="status">
            <Icon name="info" />
            <div>
              <b>{t("assets.dedup.title")}</b> {t("assets.dedup.body", { name: deduplicated.name })}
            </div>
            <Button
              size="sm"
              onClick={() => {
                onOpen(deduplicated);
              }}
            >
              {t("assets.dedup.open")}
            </Button>
            <Button
              icon
              variant="ghost"
              size="sm"
              aria-label={t("assets.dismiss")}
              onClick={clearDeduplicated}
            >
              <Icon name="close" />
            </Button>
          </div>
        ) : null}
        <UploadRows uploads={uploads} onDismiss={dismiss} onCancel={cancel} />
        {body}
      </div>
      <div className="as-foot-note v-micro">{t("assets.footNote")}</div>
    </div>
  );
}

export type AssetsPanelParams = {
  /** Opens the details of this asset. */
  assetId?: string;
  setId?: string;
  /** Opened from an Upload button: the drop zone asks for files. */
  action?: "upload";
};

/** The `assets.panel` drawer (mock `assets.panel`): the list, or one asset's details. */
export function AssetsDrawer({ params }: PanelProps<AssetsPanelParams>) {
  const assets = useProjectAssets();
  const [selected, setSelected] = useState<string | null>(params?.assetId ?? null);
  // Usages are read once per opening of the drawer (the server scans the project's documents);
  // the list, the details and the Where used tab share that read.
  useEffect(() => {
    void assets?.refreshUsages();
  }, [assets]);
  if (!assets) return null;
  if (selected !== null) {
    return (
      <AssetDetails
        assets={assets}
        assetId={selected}
        onBack={() => {
          setSelected(null);
        }}
        onSelect={setSelected}
        onNavigate={() => {
          closePanel(ASSETS_PANEL);
        }}
      />
    );
  }
  return (
    <AssetBrowser
      assets={assets}
      manageSets
      setId={params?.setId}
      pulse={params?.action === "upload"}
      onOpen={(asset) => {
        setSelected(asset.id);
      }}
    />
  );
}

/** Images shown in the tab before the rest is left to the drawer. */
const TAB_IMAGES = 6;

function TabSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="as-sb-section" aria-label={title}>
      <header className="sb-h">
        <span>{title}</span>
        <span className="v-micro">{count}</span>
      </header>
      {children}
    </section>
  );
}

/** The Assets tab of the sidebar (mock `sidebar.assets`): a summary; the drawer does the rest. */
export function AssetsTab() {
  const t = useT("common");
  const bytes = useBytes();
  const assets = useProjectAssets();
  const snapshot = useAssetsSnapshot(assets);
  const project = useLeftPanel()?.project ?? null;
  const sets = useIconSets(project);
  const faces = useFontFaces(project);
  if (!assets) return null;
  const open = (params?: AssetsPanelParams) => {
    openPanel(ASSETS_PANEL, params);
  };
  const images = snapshot.assets.filter((asset) => asset.kind === "image");
  const icons = snapshot.assets.filter((asset) => asset.kind === "icon");
  const fonts = snapshot.assets.filter((asset) => asset.kind === "font");
  const fontNames = new Map<string, string>(faces.map((face) => [face.id, face.family]));
  const families = new Map<string, Asset[]>();
  for (const font of fonts) {
    const family = fontNames.get(font.id) ?? font.name;
    const members = families.get(family);
    if (members) members.push(font);
    else families.set(family, [font]);
  }
  const others = snapshot.assets.filter(
    (asset) => asset.kind !== "image" && asset.kind !== "icon" && asset.kind !== "font",
  );
  const rows = (list: readonly Asset[]) => (
    <List>
      {list.map((asset) => (
        <Row
          key={asset.id}
          as="button"
          icon={KIND_ICON[asset.kind]}
          onClick={() => {
            open({ assetId: asset.id });
          }}
        >
          <span className="v-row__label v-ellipsis">{asset.name}</span>
          <RowMeta>{bytes(asset.size)}</RowMeta>
        </Row>
      ))}
    </List>
  );

  return (
    <div className="as-sb">
      {snapshot.status === "ready" && snapshot.assets.length === 0 ? (
        <EmptyState icon="asset" title={t("assets.empty.title")} className="shell-tab-empty">
          {t("assets.empty.body")}
        </EmptyState>
      ) : null}
      {snapshot.status === "error" ? (
        <EmptyState icon="warning" title={t("assets.loadFailed")} className="shell-tab-empty" />
      ) : null}
      {images.length > 0 ? (
        <TabSection title={t("assets.sidebar.images")} count={images.length}>
          <div className="as-sb-grid">
            {images.slice(0, TAB_IMAGES).map((asset) => (
              <button
                key={asset.id}
                type="button"
                className="as-sb-asset"
                title={referenceOf(snapshot, asset.id)}
                onClick={() => {
                  open({ assetId: asset.id });
                }}
              >
                <AssetThumb asset={asset} store={assets.thumbs} />
                <span className="v-ellipsis">{asset.name}</span>
              </button>
            ))}
          </div>
          {images.length > TAB_IMAGES ? (
            <button
              type="button"
              className="as-sb-more"
              onClick={() => {
                open();
              }}
            >
              {t("assets.sidebar.more", { count: images.length - TAB_IMAGES })}
            </button>
          ) : null}
        </TabSection>
      ) : null}
      {sets.length > 0 ? (
        <TabSection title={t("assets.sidebar.icons")} count={sets.length}>
          <List>
            {sets.map((set) => (
              <Row as="button" key={set.id} icon="star" onClick={() => open({ setId: set.id })}>
                <span className="v-row__label v-ellipsis">{set.name}</span>
                <RowMeta>{Object.keys(set.icons).length}</RowMeta>
              </Row>
            ))}
          </List>
        </TabSection>
      ) : icons.length > 0 ? (
        <TabSection title={t("assets.sidebar.icons")} count={icons.length}>
          {rows(icons)}
        </TabSection>
      ) : null}
      {fonts.length > 0 ? (
        <TabSection title={t("assets.sidebar.fonts")} count={families.size}>
          <List>
            {Array.from(families, ([family, members]) => (
              <Row
                as="button"
                key={family}
                icon="type"
                onClick={() => open({ assetId: members[0]!.id })}
              >
                <span className="v-row__label v-ellipsis">{family}</span>
                <RowMeta>{members.length}</RowMeta>
              </Row>
            ))}
          </List>
        </TabSection>
      ) : null}
      {others.length > 0 ? (
        <TabSection title={t("assets.sidebar.other")} count={others.length}>
          {rows(others)}
        </TabSection>
      ) : null}
      <div className="as-sb-foot">
        <Button
          size="sm"
          onClick={() => {
            open();
          }}
        >
          <Icon name="asset" />
          {t("assets.manage")}
        </Button>
        {assets.canEdit ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              open({ action: "upload" });
            }}
          >
            <Icon name="upload" />
            {t("assets.upload")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

definePanel<AssetsPanelParams>({
  id: ASSETS_PANEL,
  titleKey: "assets.title",
  icon: "asset",
  placement: "drawer",
  size: "lg",
  component: AssetsDrawer,
});

definePanel({
  id: "sidebar.assets",
  titleKey: "left.tabs.assets",
  icon: "asset",
  placement: "sidebar-tab",
  order: 40,
  component: AssetsTab,
});
