import { AssetId, can, type ImportId, type ProjectDocAccessor } from "@virta/schema";
import {
  addImport,
  readImports,
  removeImport,
  setImportEnabled,
  type ImportEntry,
} from "@virta/schema/ops";
import { useContext, useRef, useState } from "react";
import { Link } from "react-router";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useBytes } from "../../panels/left/assets/asset-helpers";
import {
  aliasesOf,
  useAssetsSnapshot,
  useProjectAssets,
  type ProjectAssets,
} from "../../panels/left/assets/assets-store";
import { UploadRows } from "../../panels/left/assets/UploadRows";
import { useUpload } from "../../panels/left/assets/useUpload";
import { useLeftPanel } from "../../panels/left/left-context";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  Chip,
  cx,
  Icon,
  Input,
  Modal,
  Table,
  Text,
  Toggle,
  useToast,
  type IconName,
} from "../../ui";
import { TailwindImportEditor } from "../tailwind/TailwindImportEditor";
import { workspacePath } from "../workspaces/workspace-paths";
import { WorkspacesContext } from "../workspaces/workspaces-context";
import { GitSourceEditor } from "./GitSourceEditor";
import { allowedRule, useImportAllowlist } from "./import-allowlist";
import { parseOrigins, parseTags } from "./import-input";
import { IMPORTS_PANEL, type ImportsParams, type ImportsTab } from "./imports-panel";
import "./imports.css";

/*
 * External imports (07 · External libraries, M5-15; mock components.js `libraries.imports`): CSS
 * sheets and ESM bundles uploaded as assets of the project and loaded by every frame, pinned to
 * the SHA-256 of the uploaded bytes. A bundle declares the custom elements it registers: the
 * editor never runs it to find out, the tags join the components panel as "external".
 */

const sameJson = <T,>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

type Props = {
  project: ProjectDocAccessor;
  assets: ProjectAssets | null;
  canEdit: boolean;
  initialTab?: ImportsTab;
  gitProjectId?: string;
};

export function ImportsManager({
  project,
  assets,
  canEdit,
  gitProjectId,
  initialTab = "css",
}: Props) {
  const t = useT("common");
  const [tab, setTab] = useState<ImportsTab>(
    initialTab === "git" && !gitProjectId ? "css" : initialTab,
  );
  const imports = useYValue(project.imports.y, () => readImports(project), sameJson) ?? [];
  const { uploads, upload, dismiss, cancel } = useUpload(assets);
  const nav: [ImportsTab, IconName][] = [
    ["css", "code"],
    ["tailwind", "wand"],
    ["esm", "component"],
  ];
  if (gitProjectId) nav.push(["git", "git"]);
  const editable = canEdit && assets !== null && assets.canEdit;
  const shared = { project, assets, imports, editable, upload };
  return (
    <div className="imp">
      <nav className="imp__nav" aria-label={t("imports.sections")}>
        {nav.map(([id, icon]) => (
          <button
            key={id}
            type="button"
            className={cx("imp__item", tab === id && "is-active")}
            aria-current={tab === id ? "true" : undefined}
            onClick={() => {
              setTab(id);
            }}
          >
            <Icon name={icon} />
            {t(`imports.${id}.nav`)}
          </button>
        ))}
      </nav>
      <section className="imp__body">
        {tab === "css" ? (
          <CssImports {...shared} />
        ) : tab === "tailwind" ? (
          <TailwindImportEditor project={project} editable={canEdit} />
        ) : tab === "git" && gitProjectId ? (
          <>
            <Head title={t("imports.git.nav")} body={t("imports.git.body")} />
            <GitSourceEditor projectId={gitProjectId} />
          </>
        ) : (
          <EsmImports {...shared} />
        )}
        {uploads.length > 0 ? (
          <UploadRows uploads={uploads} onDismiss={dismiss} onCancel={cancel} />
        ) : null}
      </section>
    </div>
  );
}

type SectionProps = {
  project: ProjectDocAccessor;
  assets: ProjectAssets | null;
  imports: readonly ImportEntry[];
  editable: boolean;
  upload: ReturnType<typeof useUpload>["upload"];
};

/** A hidden file input and the button that opens it. */
function useFilePicker(testId: string, accept: string, onFile: (file: File) => void) {
  const input = useRef<HTMLInputElement>(null);
  const element = (
    <input
      ref={input}
      data-testid={testId}
      type="file"
      accept={accept}
      hidden
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) onFile(file);
      }}
    />
  );
  return { element, open: () => input.current?.click() };
}

function Head({ title, body }: { title: string; body: string }) {
  return (
    <div className="imp__head">
      <h3 className="v-h2">{title}</h3>
      <p className="v-muted">{body}</p>
    </div>
  );
}

function CssImports({ project, assets, imports, editable, upload }: SectionProps) {
  const t = useT("common");
  const toast = useToast();
  const bytes = useBytes();
  const snapshot = useAssetsSnapshot(assets);
  const sheets = imports.flatMap(({ id, entry }) => (entry.kind === "css" ? [{ id, entry }] : []));
  const picker = useFilePicker("imports-css-file", ".css", (file) => {
    void upload([file]).then(([asset]) => {
      if (!asset) return;
      if (asset.kind !== "style") {
        toast({ message: t("imports.css.wrongKind"), icon: "warning" });
        return;
      }
      addImport(project, {
        kind: "css",
        assetId: AssetId.parse(asset.id),
        name: asset.name,
        sha256: asset.sha256,
      });
      toast({ message: t("imports.added", { name: asset.name }), icon: "check" });
    });
  });
  return (
    <>
      <Head title={t("imports.css.title")} body={t("imports.css.body")} />
      <div className="imp-card imp-card--flush">
        <Table className="imp-table">
          <thead>
            <tr>
              <th>{t("imports.css.file")}</th>
              <th>{t("imports.css.alias")}</th>
              <th>{t("imports.css.size")}</th>
              <th aria-label={t("imports.actions")} />
            </tr>
          </thead>
          <tbody>
            {sheets.length === 0 ? (
              <tr>
                <td colSpan={4} className="v-muted">
                  {t("imports.css.empty")}
                </td>
              </tr>
            ) : (
              sheets.map(({ id, entry }) => {
                const asset = snapshot.assets.find((each) => each.id === entry.assetId);
                const name = entry.name ?? asset?.name ?? entry.assetId;
                return (
                  <tr key={id}>
                    <td>
                      <span className="imp-file">
                        <Icon name="code" size="sm" />
                        {name}
                      </span>
                    </td>
                    <td className="v-mono">{aliasesOf(snapshot, entry.assetId)[0] ?? ""}</td>
                    <td className="v-muted">{asset ? bytes(asset.size) : ""}</td>
                    <td className="imp-end">
                      <RemoveButton project={project} id={id} name={name} editable={editable} />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>
      </div>
      <div className="imp-addrow">
        <Text variant="micro">{t("imports.css.hint")}</Text>
        <span className="imp-spacer" />
        {picker.element}
        <Button disabled={!editable} onClick={picker.open}>
          <Icon name="upload" />
          {t("imports.css.add")}
        </Button>
      </div>
    </>
  );
}

function RemoveButton({
  project,
  id,
  name,
  editable,
  tags = [],
}: {
  project: ProjectDocAccessor;
  id: ImportId;
  name: string;
  editable: boolean;
  /** Tags the import registers: pages using them stop rendering them, so removing asks first. */
  tags?: readonly string[];
}) {
  const t = useT("common");
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const remove = () => {
    setConfirming(false);
    if (removeImport(project, id)) {
      toast({ message: t("imports.removed", { name }), icon: "trash" });
    }
  };
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        icon
        disabled={!editable}
        aria-label={t("imports.remove", { name })}
        tip={t("imports.remove", { name })}
        onClick={() => {
          if (tags.length > 0) setConfirming(true);
          else remove();
        }}
      >
        <Icon name="trash" />
      </Button>
      {confirming ? (
        <Modal
          open
          size="sm"
          title={t("imports.removeDialog.title", { name })}
          onOpenChange={(open) => {
            if (!open) setConfirming(false);
          }}
          footer={
            <>
              <Button
                onClick={() => {
                  setConfirming(false);
                }}
              >
                {t("actions.cancel")}
              </Button>
              <Button variant="danger" onClick={remove}>
                {t("imports.removeDialog.confirm")}
              </Button>
            </>
          }
        >
          <p>
            {t("imports.removeDialog.body", {
              count: tags.length,
              tags: tags.map((tag) => `<${tag}>`).join(", "),
            })}
          </p>
        </Modal>
      ) : null}
    </>
  );
}

/** The domains a bundle declares, each marked by whether the workspace allows it. */
function BundleOrigins({ origins }: { origins: readonly string[] }) {
  const t = useT("common");
  const allowlist = useImportAllowlist();
  const workspaces = useContext(WorkspacesContext)?.workspaces ?? [];
  const workspace = workspaces.find((each) => each.id === allowlist?.workspaceId);
  const admin = workspace !== undefined && can(workspace.role, "manageMembers");
  const blocked = origins.some((origin) => !allowedRule(allowlist?.rules ?? [], origin));
  return (
    <div className="imp-origins">
      <Text variant="micro">{t("imports.esm.origins")}</Text>
      <ul className="imp-origins__list">
        {origins.map((origin) => {
          const rule = allowedRule(allowlist?.rules ?? [], origin);
          return (
            <li key={origin}>
              <code className="v-mono">{origin}</code>
              {rule ? (
                <Badge tone="success">
                  {rule.allowConnect ? t("imports.esm.allowedConnect") : t("imports.esm.allowed")}
                </Badge>
              ) : (
                <Badge tone="warning">
                  <Icon name="warning" size="sm" />
                  {t("imports.esm.notAllowed")}
                </Badge>
              )}
            </li>
          );
        })}
      </ul>
      {blocked && admin && workspace ? (
        <Link className="imp-origins__link" to={workspacePath(workspace.slug, "settings")}>
          <Icon name="settings" size="sm" />
          {t("imports.esm.manageAllowlist")}
        </Link>
      ) : null}
    </div>
  );
}

function EsmImports({ project, assets, imports, editable, upload }: SectionProps) {
  const t = useT("common");
  const toast = useToast();
  const bytes = useBytes();
  const snapshot = useAssetsSnapshot(assets);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [name, setName] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [originsText, setOriginsText] = useState("");
  const bundles = imports.flatMap(({ id, entry }) => (entry.kind === "esm" ? [{ id, entry }] : []));
  const tags = parseTags(tagsText);
  const origins = parseOrigins(originsText);
  const problem =
    tags.invalid.length > 0
      ? t("imports.esm.invalidTags", { tags: tags.invalid.join(", ") })
      : origins.invalid.length > 0
        ? t("imports.esm.invalidOrigins", { origins: origins.invalid.join(", ") })
        : null;
  const ready = name.trim() !== "" && tags.tags.length > 0 && problem === null;
  const picker = useFilePicker("imports-esm-file", ".js,.mjs", (file) => {
    const bundle = { name: name.trim(), tags: tags.tags, origins: origins.origins };
    void upload([file]).then(([asset]) => {
      if (!asset) return;
      if (asset.kind !== "script") {
        toast({ message: t("imports.esm.wrongKind"), icon: "warning" });
        return;
      }
      addImport(project, {
        kind: "esm",
        assetId: AssetId.parse(asset.id),
        name: bundle.name,
        sha256: asset.sha256,
        registers: bundle.tags,
        origins: bundle.origins,
      });
      setName("");
      setTagsText("");
      setOriginsText("");
      toast({
        message: t("imports.esm.added", { name: bundle.name, count: bundle.tags.length }),
        icon: "check",
      });
    });
  });
  return (
    <>
      <Head title={t("imports.esm.title")} body={t("imports.esm.body")} />
      <div className="imp-list">
        {bundles.map(({ id, entry }) => {
          const asset = snapshot.assets.find((each) => each.id === entry.assetId);
          const shown = open.has(id);
          const label = entry.name ?? asset?.name ?? entry.assetId;
          const details = [
            asset?.name,
            asset ? bytes(asset.size) : null,
            t("imports.esm.registers", { count: entry.registers.length }),
          ].filter((part): part is string => Boolean(part));
          const loaded = entry.enabled !== false;
          return (
            <div key={id} className="imp-card">
              <div className="imp-card__row">
                <div className="imp-bundle">
                  <span className="imp-bundle__ic">
                    <Icon name="component" />
                  </span>
                  <div>
                    <div className="v-title imp-bundle__name">
                      {label}
                      <Badge>{t("imports.esm.external")}</Badge>
                    </div>
                    <Text variant="micro">{details.join(" · ")}</Text>
                  </div>
                </div>
                <div className="imp-bundle__acts">
                  <span className="imp-switch">
                    <Text variant="micro" as="span">
                      {loaded ? t("imports.esm.loaded") : t("imports.esm.notLoaded")}
                    </Text>
                    <Toggle
                      label={t("imports.esm.enabled", { name: label })}
                      checked={loaded}
                      disabled={!editable}
                      onChange={(event) => {
                        setImportEnabled(project, id, event.target.checked);
                      }}
                    />
                  </span>
                  <RemoveButton
                    project={project}
                    id={id}
                    name={label}
                    editable={editable}
                    tags={entry.registers}
                  />
                </div>
              </div>
              {entry.origins?.length ? <BundleOrigins origins={entry.origins} /> : null}
              <Button
                variant="ghost"
                size="sm"
                className="imp-tags-toggle"
                aria-expanded={shown}
                onClick={() => {
                  const next = new Set(open);
                  if (shown) next.delete(id);
                  else next.add(id);
                  setOpen(next);
                }}
              >
                <Icon name={shown ? "chevD" : "chevR"} size="sm" />
                {shown
                  ? t("imports.esm.hideTags")
                  : t("imports.esm.showTags", { count: entry.registers.length })}
              </Button>
              {shown ? (
                <div className="imp-chips">
                  {entry.registers.map((tag) => (
                    <Chip key={tag} className="v-mono">{`<${tag}>`}</Chip>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="imp-card imp-add">
        <div className="v-title">{t("imports.esm.addTitle")}</div>
        <div className="imp-grid">
          <Input
            aria-label={t("imports.esm.name")}
            placeholder={t("imports.esm.namePlaceholder")}
            value={name}
            disabled={!editable}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <Input
            className="v-mono"
            aria-label={t("imports.esm.tags")}
            placeholder={t("imports.esm.tagsPlaceholder")}
            value={tagsText}
            disabled={!editable}
            onChange={(event) => {
              setTagsText(event.target.value);
            }}
          />
          <Input
            className="v-mono imp-grid__wide"
            aria-label={t("imports.esm.origins")}
            placeholder={t("imports.esm.originsPlaceholder")}
            value={originsText}
            disabled={!editable}
            onChange={(event) => {
              setOriginsText(event.target.value);
            }}
          />
        </div>
        <div className="imp-addrow">
          <Text variant="micro" className={problem ? "imp-problem" : undefined}>
            {problem ?? t("imports.esm.hint")}
          </Text>
          <span className="imp-spacer" />
          {picker.element}
          <Button disabled={!editable || !ready} onClick={picker.open}>
            <Icon name="upload" />
            {t("imports.esm.add")}
          </Button>
        </div>
      </div>
    </>
  );
}

function ImportsPanel({ params }: PanelProps<ImportsParams>) {
  const panel = useLeftPanel();
  const assets = useProjectAssets();
  if (!panel) return null;
  return (
    <ImportsManager
      project={panel.project}
      assets={assets}
      canEdit={!panel.readOnly && can(panel.pageOps.role, "editProject")}
      {...(!panel.readOnly && can(panel.pageOps.role, "connectGitAndTokens")
        ? { gitProjectId: panel.pageOps.projectId }
        : {})}
      {...(params?.tab ? { initialTab: params.tab } : {})}
    />
  );
}

definePanel<ImportsParams>({
  id: IMPORTS_PANEL,
  titleKey: "imports.title",
  icon: "download",
  placement: "modal",
  size: "xl",
  component: ImportsPanel,
});
