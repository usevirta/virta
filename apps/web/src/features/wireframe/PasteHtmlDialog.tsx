import { collectAssetRefs } from "@virta/render/assets";
import {
  createPageSourceDoc,
  pageSourceDoc,
  type BoardId,
  type NodeId,
  type WireframeMeta,
} from "@virta/schema";
import {
  buildWireframeReadModel,
  frameSizeFor,
  readBreakpointSettings,
  type ProposalInput,
} from "@virta/schema/ops";
import {
  lazy,
  Suspense,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAssetResolver } from "../../canvas/frame/useAssetResolver";
import { useTokenSheet } from "../../canvas/frame/useTokenSheet";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { PageLocksContext } from "../../locks/usePageLock";
import { useLeftPanel } from "../../panels/left/left-context";
import {
  Button,
  Checkbox,
  Icon,
  Modal,
  Segmented,
  Select,
  Tab,
  TabList,
  TabPanel,
  Tabs,
} from "../../ui";
import { PreviewFrame } from "../components/editor/ComponentPreview";
import { createWireframeProposal } from "./wireframe-proposal";
import "../../editor/code/code.css";
import "./paste-html.css";

const languages = ["html", "css"] as const;
const CodeEditor = lazy(() =>
  import("../../editor/code/CodeEditor").then((m) => ({ default: m.CodeEditor })),
);

type Props = { sectionId: NodeId; boardId: BoardId; meta: WireframeMeta; close: () => void };
type Context = Parameters<typeof createWireframeProposal>[0];

// Keep edits local until every screen can be published together.
function drafts({ ops }: Context, id: NodeId) {
  try {
    const { screens } = buildWireframeReadModel(ops.project, id);
    const { breakpoints } = readBreakpointSettings(ops.project);
    return screens.map(({ key, sketches }) => ({
      key,
      source: pageSourceDoc(createPageSourceDoc({}, "system")),
      sizes: sketches.map(({ breakpointId }) => {
        const bp = breakpoints.find((b) => b.id === breakpointId);
        return bp && { ...frameSizeFor(bp), name: bp.name, id: bp.id };
      }),
    }));
  } catch {
    return [];
  }
}

export function PasteHtmlDialog({ boardId, ...props }: Props) {
  const panel = useLeftPanel();
  const pool = useContext(SubdocPoolContext);
  const locks = useContext(PageLocksContext)?.locks;
  const t = useT();
  if (!panel || panel.readOnly || panel.boardId !== boardId) return null;
  if (!pool || !locks) return <span role="alert">{t("wireframe.paste.failed")}</span>;
  return <PasteForm {...props} context={{ ops: panel.pageOps, pool, locks }} />;
}

export function PasteForm({
  sectionId,
  meta,
  context,
  close,
}: Omit<Props, "boardId"> & { context: Context }) {
  const t = useT();
  const [screens] = useState(() => drafts(context, sectionId));
  useEffect(
    () => () => {
      for (const screen of screens) screen.source.doc.destroy();
    },
    [screens],
  );
  const [tab, setTab] = useState(screens[0]?.key);
  const [mode, setMode] = useState<ProposalInput["mode"]>("side-by-side");
  const [chosen, setChosen] = useState(meta.proposals[0]?.id);
  const proposal = meta.proposals.find((p) => p.id === chosen);
  const [error, setError] = useState("");
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, []);
  const [pending, setPending] = useState<ProposalInput | null>(null);
  const [consent, setConsent] = useState(false);
  const submitButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const active = screens.find((s) => s.key === tab);
  const { tokens } = useTokenSheet(context.ops.project);
  const htmlText = active?.source.text("html");
  const cssText = active?.source.text("css");
  const html = useDeferredValue(
    useYValue(htmlText ?? null, () => active?.source.get("html")) ?? "",
  );
  const css = useDeferredValue(useYValue(cssText ?? null, () => active?.source.get("css")) ?? "");
  const { store } = useAssetResolver();
  const aliases = useMemo(
    () => collectAssetRefs({ html, css: [css] }).filter((r) => r.kind === "alias"),
    [html, css],
  );
  useEffect(() => {
    const consumer = {};
    store?.use(consumer, aliases);
    return () => store?.release(consumer);
  }, [store, aliases]);
  const missing = aliases.filter((r) => !store || (store.settled([r]) && !store.resolve(r)));
  const preview = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const host = preview.current;
    if (!host) return;
    const observer = new ResizeObserver((entries) => setWidth(entries[0]!.contentRect.width));
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  if (!active || screens.some((s) => s.sizes.includes(undefined)))
    return <span role="alert">{t("wireframe.paste.invalid")}</span>;
  const dismissConfirmation = () => {
    setPending(null);
    setConsent(false);
  };
  const publish = async (input: ProposalInput) => {
    dismissConfirmation();
    setBusy(true);
    setError("");
    try {
      const result = await createWireframeProposal(context, input);
      if (result.status === "confirmation-required") {
        setPending(input);
      } else close();
    } catch {
      setError(t("wireframe.paste.failed"));
    } finally {
      setBusy(false);
    }
  };
  const submit = async () => {
    const pages = screens.map(({ key, source }) => ({
      screenKey: key,
      html: source.get("html"),
      css: source.get("css"),
    }));
    const empty = pages.find((p) => !p.html.trim());
    if (empty) {
      setTab(empty.screenKey);
      setError(t("wireframe.paste.empty", { screen: empty.screenKey }));
      return;
    }
    await publish({
      sectionId,
      mode,
      pages,
      ...(mode === "replace" && { proposalId: proposal?.id }),
    });
  };
  return (
    <div ref={form} className="wf-paste" role="group" aria-label={t("wireframe.paste.title")}>
      <Tabs value={tab} onValueChange={setTab}>
        <TabList aria-label={t("wireframe.paste.screens")}>
          {screens.map((s) => (
            <Tab key={s.key} value={s.key}>
              {s.key}
            </Tab>
          ))}
        </TabList>
        <TabPanel key={active.key} value={active.key} className="wf-stack">
          {languages.map((language) => {
            const editor = t("wireframe.paste.field", {
              language: t(`code.tabs.${language}`),
              screen: active.key,
            });
            return (
              <div className="wf-field" key={language}>
                <span>{editor}</span>
                <div className="wf-paste-editor">
                  <Suspense fallback={t("code.loading")}>
                    <CodeEditor
                      language={language}
                      text={active.source.text(language)}
                      tokens={tokens}
                      readOnly={busy}
                      awareness={null}
                      presence={null}
                      labels={{
                        editor,
                        readOnly: t("editor.readOnly"),
                        undo: t("code.undo"),
                        redo: t("code.redo"),
                        format: t("code.format"),
                      }}
                    />
                  </Suspense>
                </div>
              </div>
            );
          })}
        </TabPanel>
      </Tabs>
      <span className="wf-paste-hint">{t("wireframe.paste.hint")}</span>
      <div className="wf-field" ref={preview}>
        {missing.length ? (
          <span role="status" className="wf-paste-warning">
            <Icon name="warning" size="sm" />
            {t("wireframe.paste.alias", { aliases: missing.map((r) => "@" + r.alias).join(", ") })}
          </span>
        ) : null}
        {active.sizes.map((size) => {
          if (!size) return null;
          const scale = Math.min(1, width / size.w, 300 / size.h);
          const title = t("wireframe.paste.preview", {
            screen: active.key,
            name: size.name,
            width: size.w,
          });
          return (
            <div key={size.id}>
              <span>{title}</span>
              <div className="wf-paste-preview" style={{ height: size.h * scale }}>
                <div style={{ width: size.w, height: size.h, transform: `scale(${scale})` }}>
                  <PreviewFrame
                    project={context.ops.project}
                    title={title}
                    fit="fill"
                    html={html}
                    css={css}
                    dataset={meta.dataset}
                    staticFallback
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <Segmented
        block
        aria-label={t("wireframe.paste.mode")}
        disabled={busy}
        value={mode}
        onValueChange={setMode}
        options={[
          { value: "side-by-side", label: t("wireframe.paste.side") },
          { value: "replace", label: t("wireframe.paste.replace") },
        ]}
      />
      {mode === "replace" ? (
        meta.proposals.length ? (
          <label className="wf-field">
            {t("wireframe.paste.choose")}
            <Select
              disabled={busy}
              value={proposal?.id ?? ""}
              onChange={(event) => setChosen(event.target.value)}
            >
              {!proposal ? (
                <option value="" disabled>
                  {t("wireframe.paste.choose")}
                </option>
              ) : null}
              {meta.proposals.map((p) => (
                <option key={p.id} value={p.id}>
                  {t("wireframe.paste.option", {
                    label: p.label,
                    status: t(`wireframe.status.${p.status}`),
                  })}
                </option>
              ))}
            </Select>
          </label>
        ) : (
          <span>{t("wireframe.empty")}</span>
        )
      ) : null}
      {error ? <span role="alert">{error}</span> : null}
      <div className="wf-row">
        <Button variant="ghost" disabled={busy} onClick={close}>
          {t("wireframe.paste.cancel")}
        </Button>
        <Button
          ref={submitButton}
          variant="primary"
          disabled={busy || (mode === "replace" && !proposal)}
          onClick={() => void submit()}
        >
          {mode === "replace" ? t("wireframe.paste.overwrite") : t("wireframe.paste.add")}
        </Button>
      </div>
      {pending && proposal && pending.proposalId === proposal.id ? (
        <Modal
          open
          title={t("wireframe.paste.confirmTitle", { label: proposal.label })}
          finalFocus={submitButton}
          onOpenChange={(open) => {
            if (!open) dismissConfirmation();
          }}
          footer={
            <>
              <Button variant="ghost" onClick={dismissConfirmation}>
                {t("wireframe.paste.cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={() =>
                  void publish({
                    sectionId: pending.sectionId,
                    pages: pending.pages,
                    mode: "side-by-side",
                  })
                }
              >
                {t("wireframe.paste.keep")}
              </Button>
              <Button
                variant="danger"
                disabled={!consent}
                onClick={() => void publish({ ...pending, force: true })}
              >
                {t("wireframe.paste.overwrite")}
              </Button>
            </>
          }
        >
          <div className="wf-replace-warning">
            <div>
              <Icon name="warning" size="sm" />
              <span>
                <strong>{t("wireframe.paste.edited")}</strong> {t("wireframe.paste.detached")}
              </span>
            </div>
            <Checkbox checked={consent} onChange={(event) => setConsent(event.target.checked)}>
              {t("wireframe.paste.consent")}
            </Checkbox>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
