import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useIconSets } from "../../features/icons/use-icon-sets";
import { useProjectAssets } from "../../panels/left/assets/assets-store";
import { useLeftPanel } from "../../panels/left/left-context";
import { useTheme } from "../../ui";
import { setAssetCompletions } from "./completions/assets";
import { setComponentCompletions, type ComponentCatalog } from "./completions/components";
import { registerIconCompletions } from "./completions/icons";
import { registerTailwind } from "./completions/tailwind";
import { setTokenCompletions } from "./completions/tokens";
import { applyCodeTheme, monaco, MonacoBinding, setupMonaco } from "./monaco-setup";
import { bindRemoteCursors, type Presence } from "./remote-cursors";
import { bindSelectionSync, type SelectionSync, type VidTag } from "./selection-sync";
import { sourceUndo } from "./source-undo";
import { useVidNormalizer } from "./useVidNormalizer";
import type { CodeTab } from "./tabs";
import type { TokenSet } from "@virta/schema";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

export type CodeEditorLabels = {
  /** Accessible name of the editor. */
  editor: string;
  /** Shown when someone types while the editor is read-only. */
  readOnly: string;
  undo: string;
  redo: string;
  /** Context menu entry of Format document. */
  format: string;
};

/** A problem shown as a marker (an error unless said otherwise); lines and columns are 1-based. */
export type EditorProblem = {
  message: string;
  severity?: "error" | "warning";
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
};

const MARKER_OWNER = "virta.html";

export type CodeEditorHandle = {
  /** Moves the cursor to a line and scrolls it into view. */
  revealLine: (line: number, column?: number) => void;
  focus: () => void;
};

export type CodeEditorProps = {
  /** The page source text shown and edited (one tab). */
  text: Y.Text;
  /** The project's token set, suggested in CSS (`completions/tokens`). */
  tokens?: TokenSet | null;
  /** The component tags the project sees, suggested in HTML (`completions/components`). */
  utilities?: readonly string[];
  components?: ComponentCatalog | null;
  language: CodeTab["language"];
  /** True unless this client may write the page source (holds the lock, connection writable). */
  readOnly: boolean;
  labels: CodeEditorLabels;
  /** Presence of the source document: the active editor's cursor travels through it. */
  awareness: Awareness | null;
  /** This user, while their cursor is shared (the lock holder); null otherwise. */
  presence: Presence | null;
  /** Problems of the text (parse errors, email warnings), shown as markers; never blocking. */
  problems?: readonly EditorProblem[];
  /** Format document, offered in the editor's context menu. */
  onFormat?: () => void;
  /** The page `html`: add missing vids after a typing pause and on blur (lock holder only). */
  normalizeVids?: boolean;
  /** The page the text belongs to: vids the normalizer sees removed are reported for it. */
  pageId?: string;
  /** Larger type for the expanded editor (drawer). */
  large?: boolean;
  onFocusChange?: (focused: boolean) => void;
  onReady?: (handle: CodeEditorHandle | null) => void;
  /**
   * The page `html` only: the element selected in the frame (its line is highlighted and the
   * cursor goes to its opening tag); undefined turns the selection sync off.
   */
  selectedVid?: string | null;
  /** The cursor was moved (click or keys) inside the element `tag` (selection sync). */
  onCursorElement?: (tag: VidTag) => void;
};

const LINE_HEIGHT = 1.6;

function cssNumber(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Monaco bound to one page source `Y.Text` through y-monaco (04 · Code editor). The binding keeps
 * the model and the shared text in step both ways; undo and redo go to the per-user source history
 * (own edits only), the theme is generated from the `--code-*` tokens and follows the UI theme.
 */
export function CodeEditor({
  text,
  tokens = null,
  components = null,
  utilities,
  language,
  readOnly,
  labels,
  awareness,
  presence,
  problems,
  onFormat,
  normalizeVids = false,
  pageId,
  large = false,
  onFocusChange,
  onReady,
  selectedVid,
  onCursorElement,
}: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const normalizer = useVidNormalizer(normalizeVids ? text : null, !readOnly, {
    pageId: pageId ?? null,
  });
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  useEffect(() => {
    setTokenCompletions(setupMonaco(), tokens);
  }, [tokens]);
  useEffect(() => {
    setComponentCompletions(setupMonaco(), components);
  }, [components]);
  useEffect(() => {
    const model = editor?.getModel();
    if (!model || language !== "html" || !utilities?.length) return;
    const provider = registerTailwind(monaco, model, utilities);
    return () => provider.dispose();
  }, [editor, language, utilities]);
  const projectAssets = useProjectAssets();
  useEffect(() => {
    setAssetCompletions(setupMonaco(), projectAssets ? () => projectAssets.getSnapshot() : null);
  }, [projectAssets]);
  const iconSets = useIconSets(useLeftPanel()?.project ?? null);
  useEffect(() => {
    const model = editor?.getModel();
    if (!model || language !== "html") return;
    const provider = registerIconCompletions(setupMonaco(), model, iconSets);
    return () => provider.dispose();
  }, [editor, language, iconSets]);
  const { resolvedTheme } = useTheme();
  const latest = useRef({
    onFocusChange,
    onReady,
    onFormat,
    labels,
    readOnly,
    resolvedTheme,
    normalizer,
    onCursorElement,
    selectedVid,
  });
  useLayoutEffect(() => {
    latest.current = {
      onFocusChange,
      onReady,
      onFormat,
      labels,
      readOnly,
      resolvedTheme,
      normalizer,
      onCursorElement,
      selectedVid,
    };
  });

  // One editor and one model per text: switching tabs binds a fresh model to the other text.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    setupMonaco();
    const style = getComputedStyle(element);
    const fontSize = large ? 12.5 : cssNumber(style.getPropertyValue("--fs-code"), 11.5);
    const model = monaco.editor.createModel("", language);
    const theme = applyCodeTheme(element, latest.current.resolvedTheme);
    const instance = monaco.editor.create(element, {
      model,
      theme,
      readOnly: latest.current.readOnly,
      readOnlyMessage: { value: latest.current.labels.readOnly },
      ariaLabel: latest.current.labels.editor,
      automaticLayout: true,
      fixedOverflowWidgets: true,
      minimap: { enabled: false },
      fontFamily: style.getPropertyValue("--font-mono").trim() || "monospace",
      fontSize,
      lineHeight: LINE_HEIGHT,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 8,
      glyphMargin: false,
      folding: large,
      padding: { top: 8, bottom: 8 },
      scrollBeyondLastLine: false,
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      renderLineHighlight: "line",
      tabSize: 2,
      insertSpaces: true,
      detectIndentation: false,
      stickyScroll: { enabled: false },
      scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, useShadows: false },
    });
    // The shared text only ever holds `\n`. A model that starts with a single line takes the
    // platform's default line ending (CRLF on Windows), which makes the binding apply every later
    // multi-line edit at the wrong offset. Fix it before the binding listens: changing the line
    // ending later reports the whole text as replaced and would write it back to the source.
    model.setValue(text.toJSON());
    model.setEOL(monaco.editor.EndOfLineSequence.LF);
    const binding = new MonacoBinding(text, model, new Set([instance]));
    const undo = sourceUndo(text, MonacoBinding);
    // Undo and redo are the user's own source history, never Monaco's model stack.
    const actions = [
      instance.addAction({
        id: "virta.source.undo",
        label: latest.current.labels.undo,
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ],
        run: () => {
          undo.undo();
        },
      }),
      instance.addAction({
        id: "virta.source.redo",
        label: latest.current.labels.redo,
        keybindings: [
          monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ,
          monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY,
        ],
        run: () => {
          undo.redo();
        },
      }),
      // The shortcut lives in the app registry (help lists it); the menu entry is Monaco's.
      instance.addAction({
        id: "virta.source.format",
        label: latest.current.labels.format,
        contextMenuGroupId: "1_modification",
        run: () => {
          latest.current.onFormat?.();
        },
      }),
    ];
    const focus = [
      instance.onDidFocusEditorText(() => latest.current.onFocusChange?.(true)),
      instance.onDidBlurEditorText(() => {
        latest.current.normalizer.flush();
        latest.current.onFocusChange?.(false);
      }),
    ];
    setEditor(instance);
    latest.current.onReady?.({
      revealLine: (line, column = 1) => {
        instance.setPosition({ lineNumber: line, column });
        instance.revealLineInCenterIfOutsideViewport(line);
        instance.focus();
      },
      focus: () => {
        instance.focus();
      },
    });
    return () => {
      latest.current.onReady?.(null);
      setEditor(null);
      for (const disposable of [...actions, ...focus]) disposable.dispose();
      binding.destroy();
      // A completion still pending would read the disposed model: cancel it first.
      instance.trigger("unmount", "hideSuggestWidget", null);
      instance.dispose();
      model.dispose();
    };
  }, [text, language, large]);

  useEffect(() => {
    if (editor && host.current) applyCodeTheme(host.current, resolvedTheme);
  }, [editor, resolvedTheme]);

  useEffect(() => {
    editor?.updateOptions({
      readOnly,
      readOnlyMessage: { value: labels.readOnly },
      ariaLabel: labels.editor,
    });
  }, [editor, readOnly, labels.readOnly, labels.editor]);

  useEffect(() => {
    const model = editor?.getModel();
    if (!model) return;
    monaco.editor.setModelMarkers(
      model,
      MARKER_OWNER,
      (problems ?? []).map((problem) => ({
        message: problem.message,
        severity:
          problem.severity === "warning"
            ? monaco.MarkerSeverity.Warning
            : monaco.MarkerSeverity.Error,
        startLineNumber: problem.startLine,
        startColumn: problem.startColumn,
        endLineNumber: problem.endLine,
        endColumn: problem.endColumn,
      })),
    );
  }, [editor, problems]);

  // Selection sync with the frame (04 · Code editor), on the page `html` only.
  const syncing = selectedVid !== undefined;
  const sync = useRef<SelectionSync | null>(null);
  useEffect(() => {
    if (!editor || !syncing) return;
    const bound = bindSelectionSync(monaco, editor, (tag) => {
      latest.current.onCursorElement?.(tag);
    });
    bound.show(latest.current.selectedVid ?? null);
    sync.current = bound;
    return () => {
      sync.current = null;
      bound.dispose();
    };
  }, [editor, syncing]);
  useEffect(() => {
    sync.current?.show(selectedVid ?? null);
  }, [selectedVid]);

  // The active editor's cursor travels through awareness; the others render it.
  const cursors = useRef<ReturnType<typeof bindRemoteCursors> | null>(null);
  const presenceRef = useRef(presence);
  useLayoutEffect(() => {
    presenceRef.current = presence;
  });
  useEffect(() => {
    if (!editor || !awareness) return;
    const bound = bindRemoteCursors(monaco, editor, text, awareness);
    bound.setPresence(presenceRef.current);
    cursors.current = bound;
    return () => {
      cursors.current = null;
      bound.dispose();
    };
  }, [editor, awareness, text]);
  const presenceKey = presence ? `${presence.name}|${presence.color}` : "";
  useEffect(() => {
    cursors.current?.setPresence(presenceRef.current);
  }, [presenceKey]);

  return <div ref={host} className="cv-monaco" data-testid="code-editor" />;
}
