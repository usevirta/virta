// The core tabs are defined first: the code tab below replaces the shell's placeholder.
import "../../shell/panels/core-panels";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FrameModeContext, useFrameModeState } from "../../canvas/frame/frame-mode";
import { useTokenSheet } from "../../canvas/frame/useTokenSheet";
import { usePageSource } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { AuthContext } from "../../features/auth/auth-context";
import { useTailwindCss } from "../../features/tailwind/useTailwindCss";
import { useT } from "../../i18n/hooks";
import { holderColor } from "../../locks/holder";
import { usePageLock, usePageLockHolder } from "../../locks/usePageLock";
import { useLeftPanel } from "../../panels/left/left-context";
import { useEmailRuleText } from "../../panels/right/email-rule-text";
import { useEmailWarnings } from "../../panels/right/use-email-warnings";
import { definePanel, openPanel, type PanelProps } from "../../shell/panels/registry";
import { useShortcuts, useShortcutFormat } from "../../shortcuts/useShortcut";
import {
  Badge,
  Button,
  cx,
  EmptyState,
  Icon,
  Tab,
  TabList,
  Tabs,
  Tooltip,
  useToast,
} from "../../ui";
import { formatDocument } from "./format";
import { CODE_DRAWER, CODE_TABS, codeTab, isCodeTabId } from "./tabs";
import { useCodePage, type CodePage } from "./useCodePage";
import { useComponentCatalog } from "./useComponentCatalog";
import { useHtmlProblems } from "./useHtmlProblems";
import type { CodeEditorHandle, CodeEditorLabels, EditorProblem } from "./CodeEditor";
import type { HtmlProblem } from "./diagnostics";
import type { Presence } from "./remote-cursors";
import type { VidTag } from "./selection-sync";
import type { PageSourceField } from "@virta/schema";
import type * as Y from "yjs";
import "./code.css";

// Monaco is several MB: it loads the first time a code view opens, never with the editor shell.
/** The Inspect tab of the inspector (panels/right/inspect). */
const INSPECT_PANEL = "inspector.inspect";

const CodeEditor = lazy(() => import("./CodeEditor").then((m) => ({ default: m.CodeEditor })));

export type CodePanelParams = { tab?: PageSourceField };

/** Format document: Shift+Alt+F, as in VS Code (M1-06: fires inside the code editor too). */
export const FORMAT_COMBO = "shift+alt+f";

const lineCount = (text: Y.Text) => {
  const value = text.toJSON();
  let lines = 1;
  for (let i = value.indexOf("\n"); i !== -1; i = value.indexOf("\n", i + 1)) lines += 1;
  return lines;
};

type ViewProps = { page: CodePage; expanded: boolean; initialTab: PageSourceField };

/** An element picked from the code has no rect until the frame's rect map places it. */
const NO_RECT = { x: 0, y: 0, width: 0, height: 0 };

/** The code of one page: the tabs, the editor and the read-only state (04 · Code editor). */
function CodeView({ page, expanded, initialTab }: ViewProps) {
  const t = useT("common");
  const auth = useContext(AuthContext);
  const me = auth?.state.status === "authenticated" ? auth.state.user : null;
  const [tabId, setTabId] = useState<PageSourceField>(initialTab);
  const tab = codeTab(tabId);
  // Focusing the editor asks for the page lock, kept until the page changes or the view closes
  // (10 · Multiplayer). Reading never takes it.
  const [engaged, setEngaged] = useState<string | null>(null);
  const lock = usePageLock(page.sourceDocId, engaged === page.sourceDocId);
  const source = usePageSource(page.sourceDocId);
  const watched = usePageLockHolder(page.sourceDocId);
  const lockedBy = lock.lockedBy ?? watched;
  const canWrite = lock.canWrite;
  const text = source.source?.text(tab.id) ?? null;
  const lines = useYValue(text, () => (text ? lineCount(text) : 0)) ?? 0;

  const presence = useMemo<Presence | null>(() => {
    if (!canWrite || me === null) return null;
    const name = me.name.trim() || me.email;
    return {
      name,
      color: holderColor({ name, since: "", agent: false, actorId: me.id, mine: true }),
    };
  }, [canWrite, me]);

  const readOnlyMessage =
    lockedBy !== null
      ? t("code.readOnly.locked", { name: lockedBy.name })
      : lock.status === "denied" || source.denied
        ? t("code.readOnly.denied")
        : t("code.readOnly.waiting");
  const tabLabel = t(`code.tabs.${tab.labelKey}`);
  const labels: CodeEditorLabels = {
    editor: t("code.editorLabel", { tab: tabLabel, page: page.name }),
    readOnly: readOnlyMessage,
    undo: t("code.undo"),
    redo: t("code.redo"),
    format: t("code.format"),
  };

  // HTML parse errors: markers in the editor and the first one under it, never blocking typing.
  const problems = useHtmlProblems(tab.id === "html" ? text : null);
  const markers = useMemo<EditorProblem[]>(() => {
    const describe = (problem: HtmlProblem) =>
      problem.kind === "unclosed"
        ? t("code.problems.unclosed", { tag: problem.subject })
        : problem.kind === "stray"
          ? t("code.problems.stray", { tag: problem.subject })
          : t("code.problems.syntax", { code: problem.subject });
    return problems.map((problem) => ({ ...problem, message: describe(problem) }));
  }, [problems, t]);
  const firstProblem = markers[0];
  // Email pages: unsupported constructs as warning markers on the tab they are in.
  const left = useLeftPanel();
  const emailWarnings = useEmailWarnings(left?.project ?? null, page.kind, page.sourceDocId);
  const { tokens } = useTokenSheet(left?.project ?? null);
  const { utilities } = useTailwindCss(left?.project ?? null);
  const components = useComponentCatalog(left?.project ?? null);
  const ruleText = useEmailRuleText();
  const editorProblems = useMemo<EditorProblem[]>(
    () => [
      ...markers,
      ...emailWarnings
        .filter((warning) => warning.field === tab.id)
        .map((warning) => ({
          message: t("emailLint.marker", {
            title: ruleText(warning.rule).title,
            subject: warning.subject,
          }),
          severity: "warning" as const,
          startLine: warning.startLine,
          startColumn: warning.startColumn,
          endLine: warning.endLine,
          endColumn: warning.endColumn,
        })),
    ],
    [markers, emailWarnings, tab.id, ruleText, t],
  );

  // Selection sync (04 · Code editor): the element selected in the frame (edit mode) is the one
  // shown in the HTML, and moving the cursor inside an element selects it in the frame.
  const modes = useContext(FrameModeContext);
  const modeState = useFrameModeState(modes);
  const selectedVid =
    modeState.mode === "edit" && modeState.frameId === page.frameId
      ? (modeState.element?.vid ?? null)
      : null;
  const selectFromCode = useCallback(
    (tag: VidTag) => {
      if (!modes) return;
      const state = modes.getSnapshot();
      if (state.mode !== "edit" || state.frameId !== page.frameId)
        modes.enter(page.frameId, "edit");
      modes.selectElement(page.frameId, { vid: tag.vid, tag: tag.tag, rect: NO_RECT });
    },
    [modes, page.frameId],
  );
  const editorHandle = useRef<CodeEditorHandle | null>(null);
  const host = useRef<HTMLDivElement>(null);

  // Format document (04 · Code editor): explicit only, on the active tab, as one undo step.
  const toast = useToast();
  const blocked = lockedBy !== null || lock.status === "denied" || source.denied;
  const runFormat = useCallback(() => {
    if (text === null) return;
    formatDocument(text, tab.language).catch(() => {
      toast({ message: t("code.formatFailed"), icon: "warning" });
    });
  }, [text, tab.language, toast, t]);
  const formatRequested = useRef(false);
  const requestFormat = () => {
    if (text === null || blocked) return;
    if (canWrite) {
      runFormat();
      return;
    }
    // Formatting writes: take the lock first, then format once the source is writable.
    formatRequested.current = true;
    setEngaged(page.sourceDocId);
  };
  useEffect(() => {
    if (blocked) formatRequested.current = false;
    if (!canWrite || !formatRequested.current) return;
    formatRequested.current = false;
    runFormat();
  }, [blocked, canWrite, runFormat]);
  const formatShortcut = useShortcutFormat()(FORMAT_COMBO);
  useShortcuts([
    {
      id: "code.format",
      combo: FORMAT_COMBO,
      group: "edit",
      labelKey: "formatDocument",
      allowInInput: true,
      when: () => host.current?.contains(document.activeElement) ?? false,
      run: requestFormat,
    },
  ]);

  return (
    <div ref={host} className={cx("cv-host", expanded && "cv-host--expanded")}>
      <Tabs
        className="cv-bar"
        value={tab.id}
        onValueChange={(value) => {
          if (isCodeTabId(value)) setTabId(value);
        }}
      >
        <TabList className="cv-tabs" aria-label={t("code.tabsLabel")}>
          {CODE_TABS.map((item) => (
            <Tab key={item.id} value={item.id}>
              {t(`code.tabs.${item.labelKey}`)}
            </Tab>
          ))}
        </TabList>
      </Tabs>
      <div className="cv-meta">
        <div className="cv-meta__info">
          <Icon name={page.kind === "email" ? "mail" : "page"} size="sm" />
          <b className="v-ellipsis">{page.name}</b>
          {selectedVid !== null && tab.id === "html" ? (
            <Badge tone="accent" data-testid="code-selected-vid">
              {selectedVid}
            </Badge>
          ) : (
            <span>{tab.id === "managedCss" ? t("code.managedHint") : tabLabel}</span>
          )}
          {blocked ? (
            <Tooltip content={readOnlyMessage}>
              <Badge tone="warning" tabIndex={0}>
                <Icon name="lock" size="sm" />
                {t("code.readOnly.badge")}
              </Badge>
            </Tooltip>
          ) : null}
        </div>
        <div className="cv-actions">
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={t("code.format")}
            tip={t("code.format")}
            kbd={formatShortcut}
            disabled={blocked || text === null}
            onClick={requestFormat}
          >
            <Icon name="wand" />
          </Button>
          {expanded ? null : (
            <Button
              icon
              variant="ghost"
              size="sm"
              aria-label={t("code.expand")}
              tip={t("code.expand")}
              onClick={() => {
                openPanel(CODE_DRAWER, { tab: tab.id } satisfies CodePanelParams);
              }}
            >
              <Icon name="expand" />
            </Button>
          )}
        </div>
      </div>
      <div className="cv-scroll">
        {text === null ? null : (
          <Suspense
            fallback={
              <p role="status" className="cv-loading">
                {t("code.loading")}
              </p>
            }
          >
            <CodeEditor
              key={`${page.sourceDocId}:${tab.id}`}
              text={text}
              tokens={tokens}
              components={components}
              utilities={utilities}
              language={tab.language}
              normalizeVids={tab.id === "html"}
              pageId={page.id}
              readOnly={!canWrite}
              labels={labels}
              awareness={source.awareness}
              presence={presence}
              large={expanded}
              problems={editorProblems}
              onFormat={requestFormat}
              onReady={(handle) => {
                editorHandle.current = handle;
              }}
              onFocusChange={(focused) => {
                if (focused) setEngaged(page.sourceDocId);
              }}
              {...(tab.id === "html" && modes
                ? { selectedVid, onCursorElement: selectFromCode }
                : {})}
            />
          </Suspense>
        )}
        {firstProblem ? (
          <button
            type="button"
            className="cv-problem"
            onClick={() => {
              editorHandle.current?.revealLine(firstProblem.startLine, firstProblem.startColumn);
            }}
          >
            <Icon name="error" size="sm" />
            <span className="v-ellipsis">
              {t("code.problems.line", {
                line: firstProblem.startLine,
                message: firstProblem.message,
              })}
            </span>
            {markers.length > 1 ? (
              <span className="cv-problem__more">
                {t("code.problems.more", { count: markers.length - 1 })}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
      <div className="cv-foot">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            openPanel(INSPECT_PANEL);
          }}
        >
          <Icon name="inspect" />
          {t("code.inspect")}
        </Button>
        <span className="v-micro">{t("code.lines", { count: lines })}</span>
      </div>
    </div>
  );
}

/** The Code tab (inspector) and the large code editor (drawer): the selected frame's page. */
export function CodePanel({ params, placement }: PanelProps<CodePanelParams>) {
  const t = useT("common");
  const left = useLeftPanel();
  const page = useCodePage(left?.project ?? null, left?.boardId ?? null, left?.selection ?? null);
  if (page === null) {
    return (
      <EmptyState icon="code" title={t("code.empty.title")} className="shell-tab-empty">
        {t("code.empty.body")}
      </EmptyState>
    );
  }
  return (
    <CodeView
      key={page.id}
      page={page}
      expanded={placement === "drawer"}
      initialTab={isCodeTabId(params?.tab) ? params.tab : "html"}
    />
  );
}

definePanel<CodePanelParams>({
  id: "inspector.code",
  titleKey: "shell.tabs.code",
  icon: "code",
  placement: "inspector-tab",
  order: 30,
  component: CodePanel,
});

definePanel<CodePanelParams>({
  id: CODE_DRAWER,
  titleKey: "shell.tabs.code",
  icon: "code",
  placement: "drawer",
  size: "xl",
  component: CodePanel,
});
