import { NotFoundError } from "@virta/schema";
import {
  applyImportPlan,
  collectionSlug,
  exportDtcg,
  importDtcg,
  importFigmaVariables,
  planImport,
  slugify,
  type ConflictPolicy,
  type ImportResult,
} from "@virta/tokens";
import { useMemo, useRef, useState } from "react";
import { useT } from "../../i18n/hooks";
import {
  Button,
  Icon,
  Input,
  Menu,
  Modal,
  Prop,
  Segmented,
  Select,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  type MenuEntry,
} from "../../ui";
import { useEditor } from "./editor-context";
import { FigmaUrlSource } from "./FigmaUrlSource";
import { ImportIssues, ImportPreview } from "./ImportPreview";
import type { Collection, CollectionId, TokenSet } from "@virta/schema";

type Kind = "dtcg" | "figma";

const NEW_COLLECTION = "" as const;
const FIGMA_FILE = "figma-variables.json";
const EXPORT_FILE = "tokens.json";
const FILE_TAB = "file";
const URL_TAB = "url";

function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function exportTokens(tokens: TokenSet, name: string) {
  download(name, JSON.stringify(exportDtcg(tokens).document, null, 2));
}

function uniqueCollectionName(tokens: TokenSet, base: string): string {
  const taken = new Set(Object.values(tokens.collections).map((c) => collectionSlug(c)));
  let name = base;
  for (let n = 2; taken.has(collectionSlug({ id: "", name })); n += 1) name = `${base} ${n}`;
  return name;
}

function countOf(result: ImportResult) {
  const collections = Object.values(result.tokens.collections);
  return {
    collections: collections.length,
    modes: collections.reduce((sum, c) => sum + c.modes.length, 0),
    variables: collections.reduce((sum, c) => sum + Object.keys(c.variables).length, 0),
  };
}

function ImportDialog({
  kind,
  projectId,
  onClose,
}: {
  projectId: string | undefined;
  kind: Kind;
  onClose: () => void;
}) {
  const t = useT("tokens");
  const { project, tokens, run, fail } = useEditor();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; content: unknown } | null>(null);
  const [target, setTarget] = useState<CollectionId | typeof NEW_COLLECTION>(NEW_COLLECTION);
  const [newName, setNewName] = useState("");
  const [policy, setPolicy] = useState<ConflictPolicy>("skip");

  const existing = target === NEW_COLLECTION ? undefined : tokens.collections[target];
  const defaultMode = existing?.modes.find((mode) => mode.id === existing.defaultModeId);
  const targetName = target === NEW_COLLECTION ? newName.trim() : existing?.name;
  const modeName = target === NEW_COLLECTION ? undefined : defaultMode?.name;
  const result = useMemo<ImportResult | null>(() => {
    if (!file) return null;
    if (kind === "figma") return importFigmaVariables(file.content, file.name);
    return importDtcg([{ name: file.name, content: file.content }], {
      collectionName: targetName,
      modeName,
    });
  }, [file, kind, targetName, modeName]);
  const found = result ? countOf(result) : null;
  const plan = useMemo(
    () =>
      result && found && found.variables > 0 ? planImport(tokens, result.tokens, policy) : null,
    [result, found, tokens, policy],
  );

  const failure =
    result && !plan ? result.issues.find((entry) => entry.severity === "error") : null;
  const conflicts = plan?.entries.some(
    (entry) => entry.status === "skipped" || entry.status === "changed",
  );
  const changes = plan?.entries.filter(
    (e) => e.status === "added" || e.status === "changed",
  ).length;

  const sourceVersion = useRef(0);
  const pick = async (picked: File | undefined) => {
    if (!picked) return;
    const version = ++sourceVersion.current;
    const text = await picked.text();
    if (version !== sourceVersion.current) return;
    setFile({ name: picked.name, content: text });
    setNewName(uniqueCollectionName(tokens, picked.name.replace(/\.[^.]*$/, "") || "Imported"));
  };

  const apply = () => {
    if (!plan) return;
    let stale = false;
    const done = run(() => {
      try {
        applyImportPlan(project, plan, "user");
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
        stale = true;
      }
    });
    if (stale) fail("importStale");
    if (done) onClose();
  };

  const picker = (
    <div className="tk-imp__pick">
      <input
        ref={input}
        className="v-visually-hidden"
        type="file"
        accept=".json,application/json"
        aria-label={t("import.file")}
        onChange={(event) => {
          void pick(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <Button
        onClick={() => {
          input.current?.click();
        }}
      >
        <Icon name="upload" />
        {file ? t("import.chooseOther") : t("import.choose")}
      </Button>
      <span className="v-muted tk-imp__name">{file ? file.name : t("import.noFile")}</span>
    </div>
  );

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      title={t(`import.${kind}.title`)}
      description={t(`import.${kind}.description`)}
      footer={
        <>
          <Button onClick={onClose}>{t("import.cancel")}</Button>
          <Button variant="primary" disabled={!plan || !changes} onClick={apply}>
            {t("import.apply")}
          </Button>
        </>
      }
    >
      <div className="tk-imp">
        {kind === "figma" ? (
          <Tabs
            defaultValue={FILE_TAB}
            onValueChange={() => {
              sourceVersion.current++;
              setFile(null);
            }}
          >
            <TabList aria-label={t("import.figma.source")}>
              <Tab value={FILE_TAB}>{t("import.figma.sources.file")}</Tab>
              <Tab value={URL_TAB} disabled={!projectId}>
                {t("import.figma.sources.url")}
              </Tab>
            </TabList>
            <TabPanel value={FILE_TAB} className="tk-imp__source">
              {picker}
            </TabPanel>
            <TabPanel value={URL_TAB} className="tk-imp__source">
              {projectId && (
                <FigmaUrlSource
                  projectId={projectId}
                  onPreview={(content) =>
                    setFile(content === null ? null : { name: FIGMA_FILE, content })
                  }
                />
              )}
            </TabPanel>
          </Tabs>
        ) : (
          picker
        )}
        {failure ? (
          <div className="tk-alert" role="alert">
            <Icon name="error" size="sm" />
            <span>{t(`import.issue.${failure.code}`)}</span>
          </div>
        ) : null}
        {result && !plan && !failure ? <p className="v-muted">{t("import.nothing")}</p> : null}
        {plan && found ? (
          <>
            <p className="v-muted tk-imp__found">
              {t("import.found", {
                collections: found.collections,
                modes: found.modes,
                variables: found.variables,
              })}
            </p>
            {kind === "dtcg" ? (
              <>
                <Prop label={t("import.into")} htmlFor="tk-imp-target">
                  <Select
                    id="tk-imp-target"
                    value={target}
                    onChange={(event) => {
                      setTarget(event.target.value as CollectionId | typeof NEW_COLLECTION);
                    }}
                  >
                    <option value={NEW_COLLECTION}>{t("import.newCollection")}</option>
                    {Object.values(tokens.collections).map((collection: Collection) => (
                      <option key={collection.id} value={collection.id}>
                        {collection.name}
                      </option>
                    ))}
                  </Select>
                </Prop>
                {target === NEW_COLLECTION ? (
                  <Prop label={t("import.name")} htmlFor="tk-imp-name">
                    <Input
                      id="tk-imp-name"
                      value={newName}
                      spellCheck={false}
                      onChange={(event) => {
                        setNewName(event.target.value);
                      }}
                    />
                  </Prop>
                ) : null}
                <p className="v-micro tk-imp__hint">{t("import.groupsHint")}</p>
              </>
            ) : null}
            {conflicts ? (
              <Prop label={t("import.conflicts")}>
                <Segmented
                  aria-label={t("import.conflicts")}
                  value={policy}
                  onValueChange={setPolicy}
                  options={[
                    { value: "skip", label: t("import.skip") },
                    { value: "overwrite", label: t("import.overwrite") },
                  ]}
                />
              </Prop>
            ) : null}
            <ImportPreview entries={plan.entries} />
          </>
        ) : null}
        {result && plan ? <ImportIssues issues={result.issues} /> : null}
      </div>
    </Modal>
  );
}

/** The "Import / export" menu of the editor: DTCG and Figma import (editors only) and DTCG export. */
export function ImportExportMenu({
  projectId,
  collection,
}: {
  projectId: string | undefined;
  collection: Collection | undefined;
}) {
  const t = useT("tokens");
  const { tokens, readOnly } = useEditor();
  const [dialog, setDialog] = useState<Kind | null>(null);
  const items: MenuEntry[] = [];
  if (!readOnly) {
    items.push(
      {
        label: t("io.importDtcg"),
        icon: "download",
        onSelect: () => {
          setDialog("dtcg");
        },
      },
      {
        label: t("io.importFigma"),
        icon: "download",
        onSelect: () => {
          setDialog("figma");
        },
      },
      { separator: true },
    );
  }
  items.push({
    label: t("io.exportAll"),
    icon: "upload",
    disabled: Object.keys(tokens.collections).length === 0,
    onSelect: () => {
      exportTokens(tokens, EXPORT_FILE);
    },
  });
  if (collection && Object.keys(tokens.collections).length > 1) {
    items.push({
      label: t("io.exportCollection", { name: collection.name }),
      icon: "upload",
      onSelect: () => {
        exportTokens(
          { ...tokens, collections: { [collection.id]: collection } },
          `${slugify(collection.name)}.tokens.json`,
        );
      },
    });
  }
  return (
    <>
      <Menu
        aria-label={t("io.menu")}
        placement="bottom-end"
        trigger={
          <Button variant="ghost" size="sm" className="tk-io">
            <Icon name="download" />
            {readOnly ? t("io.export") : t("io.menu")}
          </Button>
        }
        items={items}
      />
      {dialog && !readOnly ? (
        <ImportDialog
          projectId={projectId}
          kind={dialog}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
    </>
  );
}
