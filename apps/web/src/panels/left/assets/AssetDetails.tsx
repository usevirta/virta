import { ASSET_ALIAS_PATTERN } from "@virta/schema/storage/keys";
import { useId, useRef, useState } from "react";
import { Trans } from "react-i18next";
import { useErrorMessage } from "../../../app/use-error-message";
import { FontsManager, FontSpecimen } from "../../../features/fonts/FontsManager";
import { useFormat, useT } from "../../../i18n/hooks";
import {
  Badge,
  Button,
  Field,
  Icon,
  Spacer,
  Tab,
  TabList,
  TabPanel,
  Table,
  Tabs,
  Tooltip,
  useToast,
} from "../../../ui";
import { KIND_ICON, useBytes, useCopyReference } from "./asset-helpers";
import {
  aliasesOf,
  referenceOf,
  useAssetsSnapshot,
  usesOf,
  type ProjectAssets,
} from "./assets-store";
import { AssetThumb } from "./AssetThumb";
import { AssetUsages } from "./AssetUsages";
import { extensionOf, isRaster } from "./upload-files";
import { UploadRows } from "./UploadRows";
import { useUpload } from "./useUpload";
import type { Asset } from "./assets-api";
import type { ReactNode } from "react";

const VARIANTS = ["thumbnail", "large", "webp"] as const;

/** The details tabs (mock: Details, Where used). */
const DETAILS_TAB = "details";
const USAGES_TAB = "usages";

/** What an alias is written after in pages. */
const ALIAS_PREFIX = "asset://@";

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <tr>
      <td className="v-muted">{label}</td>
      <td>{children}</td>
    </tr>
  );
}

/** Edits the asset's alias: creates, renames or removes it (empty). */
function AliasEditor({ assets, asset }: { assets: ProjectAssets; asset: Asset }) {
  const t = useT("common");
  const toast = useToast();
  const message = useErrorMessage();
  const id = useId();
  const snapshot = useAssetsSnapshot(assets);
  const current = aliasesOf(snapshot, asset.id)[0] ?? null;
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const value = draft ?? current ?? "";
  const name = value.trim();
  const invalid = name !== "" && !ASSET_ALIAS_PATTERN.test(name);
  const taken = snapshot.aliases.some(
    (entry) => entry.alias === name && entry.assetId !== asset.id,
  );
  const error = invalid
    ? t("assets.details.aliasInvalid")
    : taken
      ? t("assets.details.aliasTaken")
      : refused;
  const unchanged = name === (current ?? "");

  const save = async () => {
    if (error !== null || unchanged || busy) return;
    setBusy(true);
    const code = await assets.setAlias(asset.id, current, name);
    setBusy(false);
    if (code === null) {
      setDraft(null);
      setRefused(null);
      toast({
        message:
          name === ""
            ? t("assets.details.aliasRemoved")
            : t("assets.details.aliasSaved", { alias: name }),
        icon: "check",
      });
    } else {
      setRefused(code === "conflict" ? t("assets.details.aliasTaken") : message(code));
    }
  };

  return (
    <>
      <label className="v-label as-lbl" htmlFor={id}>
        {t("assets.details.alias")}
      </label>
      <div className="as-aliasrow">
        <Field
          id={id}
          aria-label={t("assets.details.alias")}
          pre={<span className="v-mono">{ALIAS_PREFIX}</span>}
          className="as-aliasfield"
          value={value}
          placeholder={t("assets.details.aliasPlaceholder")}
          spellCheck={false}
          disabled={!assets.canEdit || busy}
          aria-invalid={error !== null}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            setDraft(event.target.value);
            setRefused(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") void save();
          }}
        />
        {assets.canEdit ? (
          <Button
            variant="primary"
            disabled={error !== null || unchanged || busy}
            onClick={() => void save()}
          >
            {t("assets.details.saveAlias")}
          </Button>
        ) : null}
      </div>
      <div
        id={`${id}-hint`}
        className={error === null ? "v-micro as-aliasmsg" : "v-micro as-aliasmsg is-error"}
      >
        {error ??
          (name === "" ? (
            t("assets.details.aliasNone")
          ) : (
            <Trans
              i18nKey="assets.details.aliasSet"
              ns="common"
              values={{ alias: name }}
              components={{ ref: <span className="v-mono" /> }}
            />
          ))}
      </div>
    </>
  );
}

/**
 * One asset (mock `assets.panel` detail view): preview, `asset://` reference with copy, alias,
 * "replace file" for aliased assets (a new asset, then every alias moves to it), generated
 * variants, sanitization and metadata.
 */
export function AssetDetails({
  assets,
  assetId,
  onBack,
  onSelect,
  onNavigate,
}: {
  assets: ProjectAssets;
  assetId: string;
  onBack: () => void;
  /** Shows another asset (the replacement). */
  onSelect: (assetId: string) => void;
  /** Called after a usage row navigated to the board or an editor. */
  onNavigate?: () => void;
}) {
  const t = useT("common");
  const toast = useToast();
  const bytes = useBytes();
  const format = useFormat();
  const copy = useCopyReference();
  const snapshot = useAssetsSnapshot(assets);
  const { upload, uploads, dismiss, cancel } = useUpload(assets);
  const [replacing, setReplacing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const asset = snapshot.assets.find((entry) => entry.id === assetId);
  const retryUsages = () => {
    void assets.refreshUsages();
  };
  if (!asset) {
    return (
      <div className="as-root">
        <div className="as-top">
          <div className="as-dhead">
            <Button variant="ghost" size="sm" onClick={onBack}>
              <Icon name="arrowLeft" />
              {t("assets.details.back")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const reference = referenceOf(snapshot, asset.id);
  const alias = aliasesOf(snapshot, asset.id)[0];
  const svg = asset.mime === "image/svg+xml";
  const pending = asset.status === "pending";

  const replace = async (file: File) => {
    if (alias === undefined) return;
    setReplacing(true);
    const [created] = await upload([file]);
    if (created) {
      const code = await assets.repoint(asset.id, created.id);
      toast(
        code === null
          ? { message: t("assets.details.replaced", { alias }), icon: "check" }
          : { message: t("assets.details.replaceFailed"), icon: "warning" },
      );
      if (code === null) onSelect(created.id);
    }
    setReplacing(false);
  };

  const uses = usesOf(snapshot, asset.id);
  const remove = async () => {
    setDeleting(true);
    const code = await assets.remove(asset.id);
    setDeleting(false);
    if (code === null) {
      toast({ message: t("assets.details.deleted"), icon: "trash" });
      onBack();
    } else {
      toast({ message: t("assets.details.deleteFailed"), icon: "warning" });
    }
  };

  const replaceButton = (
    <Button
      size="sm"
      disabled={alias === undefined || replacing}
      onClick={() => {
        fileInput.current?.click();
      }}
    >
      <Icon name="upload" />
      {t("assets.details.replace")}
    </Button>
  );

  return (
    <div className="as-root">
      <div className="as-top">
        <div className="as-dhead">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <Icon name="arrowLeft" />
            {t("assets.details.back")}
          </Button>
          <Spacer />
          {assets.canEdit ? (
            <>
              <Tooltip
                content={
                  alias === undefined
                    ? t("assets.details.replaceNeedsAlias")
                    : t("assets.details.replaceTip")
                }
              >
                <span className="as-tipwrap">{replaceButton}</span>
              </Tooltip>
              <input
                ref={fileInput}
                type="file"
                hidden
                accept={`.${extensionOf(asset.name)}`}
                data-testid="assets-replace-file"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void replace(file);
                }}
              />
              {asset.projectId === null ? (
                <Tooltip content={t("assets.details.deleteShared")}>
                  <span className="as-tipwrap">
                    <Button
                      icon
                      variant="ghost"
                      size="sm"
                      aria-label={t("assets.details.delete")}
                      disabled
                    >
                      <Icon name="trash" />
                    </Button>
                  </span>
                </Tooltip>
              ) : (
                <Button
                  icon
                  variant="ghost"
                  size="sm"
                  aria-label={t("assets.details.delete")}
                  tip={t("assets.details.delete")}
                  aria-expanded={confirming}
                  onClick={() => {
                    setConfirming((open) => !open);
                  }}
                >
                  <Icon name="trash" />
                </Button>
              )}
            </>
          ) : null}
        </div>
      </div>
      {confirming ? (
        <div className="as-notice as-notice--danger as-dconfirm" role="alert">
          <Icon name="warning" />
          <div>
            <b>{t("assets.details.deleteTitle", { name: asset.name })}</b>{" "}
            {uses === null
              ? t("assets.details.deleteUnknown")
              : uses === 0
                ? t("assets.details.deleteUnused")
                : t("assets.details.deleteUsed", { count: uses })}
          </div>
          <Button size="sm" variant="danger" disabled={deleting} onClick={() => void remove()}>
            {t("assets.details.deleteConfirm")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setConfirming(false);
            }}
          >
            {t("assets.details.deleteCancel")}
          </Button>
        </div>
      ) : null}
      {uploads.length > 0 ? (
        <div className="as-dupload">
          <UploadRows uploads={uploads} onDismiss={dismiss} onCancel={cancel} />
        </div>
      ) : null}
      <div className={`as-hero as-hero--${asset.kind}`}>
        {asset.kind === "font" ? (
          <FontSpecimen asset={asset} />
        ) : (
          <AssetThumb asset={asset} store={assets.previews} />
        )}
      </div>
      <div className="as-dtitle">
        <div className="as-dname">{asset.name}</div>
        <div className="as-dbadges">
          <Badge>
            <Icon name={KIND_ICON[asset.kind]} size="sm" />
            {t(`assets.kind.${asset.kind}`)}
          </Badge>
          {asset.kind === "font" && (
            <Badge tone="accent">{t("assets.details.registeredFamily")}</Badge>
          )}
          {svg && !pending ? (
            <Badge tone="success">
              <Icon name="checkCircle" size="sm" />
              {t("assets.details.sanitizedBadge")}
            </Badge>
          ) : null}
          {pending ? <Badge tone="warning">{t("assets.processing")}</Badge> : null}
        </div>
      </div>

      <Tabs defaultValue={DETAILS_TAB} className="as-tabs">
        <TabList aria-label={asset.name}>
          <Tab value={DETAILS_TAB}>{t("assets.details.tabs.details")}</Tab>
          <Tab value={USAGES_TAB} {...(uses === null ? {} : { count: uses })}>
            {t("assets.details.tabs.usages")}
          </Tab>
        </TabList>
        <TabPanel value={DETAILS_TAB}>
          <section className="as-sec" aria-label={t("assets.details.reference")}>
            <h3 className="as-h">{t("assets.details.reference")}</h3>
            <div className="as-refrow">
              <span className="v-mono as-ref">{reference}</span>
              <Button
                size="sm"
                onClick={() => {
                  copy(reference);
                }}
              >
                <Icon name="copy" />
                {t("assets.details.copy")}
              </Button>
            </div>
            <AliasEditor key={asset.id} assets={assets} asset={asset} />
          </section>

          {isRaster(asset.mime) ? (
            <section className="as-sec" aria-label={t("assets.details.variants")}>
              <h3 className="as-h">{t("assets.details.variants")}</h3>
              <div className="as-vars">
                {VARIANTS.map((variant) => (
                  <div key={variant} className="as-var">
                    <span className="as-var__n">{t(`assets.details.variant.${variant}`)}</span>
                    <span className="v-muted">{t(`assets.details.variantSize.${variant}`)}</span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {svg ? (
            <section className="as-sec" aria-label={t("assets.details.sanitization")}>
              <h3 className="as-h">{t("assets.details.sanitization")}</h3>
              <div className={`as-notice ${pending ? "as-notice--warn" : "as-notice--ok"}`}>
                <Icon name={pending ? "clock" : "checkCircle"} />
                <div>
                  <b>
                    {pending
                      ? t("assets.details.sanitizing.title")
                      : t("assets.details.sanitized.title")}
                  </b>{" "}
                  {pending
                    ? t("assets.details.sanitizing.body")
                    : t("assets.details.sanitized.body")}
                </div>
              </div>
            </section>
          ) : null}

          {asset.kind === "font" && <FontsManager asset={asset} editable={assets.canEdit} />}
          <section className="as-sec" aria-label={t("assets.details.metadata")}>
            <h3 className="as-h">{t("assets.details.metadata")}</h3>
            <Table className="as-meta">
              <tbody>
                <MetaRow label={t("assets.details.meta.type")}>
                  {extensionOf(asset.name).toUpperCase() || asset.mime}
                </MetaRow>
                <MetaRow label={t("assets.details.meta.size")}>{bytes(asset.size)}</MetaRow>
                {asset.width !== null && asset.height !== null ? (
                  <MetaRow label={t("assets.details.meta.dimensions")}>
                    {t("assets.details.dimensions", {
                      width: format.number(asset.width),
                      height: format.number(asset.height),
                    })}
                  </MetaRow>
                ) : null}
                <MetaRow label={t("assets.details.meta.uploaded")}>
                  {format.date(Date.parse(asset.createdAt))}
                </MetaRow>
                <MetaRow label={t("assets.details.meta.sha256")}>
                  <span className="v-mono">{asset.sha256.slice(0, 16)}…</span>
                </MetaRow>
              </tbody>
            </Table>
          </section>
        </TabPanel>
        <TabPanel value={USAGES_TAB}>
          <AssetUsages
            assets={assets}
            assetId={asset.id}
            failed={snapshot.usagesFailed}
            onRetry={retryUsages}
            {...(onNavigate ? { onNavigate } : {})}
          />
        </TabPanel>
      </Tabs>
    </div>
  );
}
