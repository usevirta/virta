import { collectVidElements } from "@virta/schema/vid";
import type * as MonacoApi from "monaco-editor";
import type { editor as MonacoEditor, IDisposable } from "monaco-editor";

type Monaco = typeof MonacoApi;

/** An element of the page `html` that carries a vid, with where it sits in the source. */
export type VidTag = {
  vid: string;
  tag: string;
  /** Offset of `<` of the opening tag. */
  start: number;
  /** Offset just after the opening tag's `>`. */
  end: number;
  /** Offset where the element ends (after its end tag, or where the parser closed it). */
  elementEnd: number;
};

/**
 * The elements of `html` that carry a vid, in document order, located with the vid parser
 * (M1-13). Elements without a vid (not normalized yet) are left out.
 */
export function vidTags(html: string): VidTag[] {
  const tags: VidTag[] = [];
  for (const element of collectVidElements(html)) {
    const vid = element.attribute?.value;
    if (!vid) continue;
    tags.push({
      vid,
      tag: element.tagName,
      start: element.start,
      end: element.end,
      elementEnd: element.elementEnd,
    });
  }
  return tags;
}

/** The opening tag of the element with `vid` (the first one, when markup repeats it). */
export function vidRange(tags: readonly VidTag[], vid: string): VidTag | null {
  return tags.find((tag) => tag.vid === vid) ?? null;
}

/**
 * The innermost element containing the source offset (from its `<` to its end), or null when
 * the offset is outside every element with a vid. Between two siblings the later one wins.
 */
export function vidAtOffset(tags: readonly VidTag[], offset: number): VidTag | null {
  let found: VidTag | null = null;
  for (const tag of tags) {
    if (tag.start > offset) break;
    // Document order: a later start that still contains the offset is nested deeper.
    if (offset <= tag.elementEnd) found = tag;
  }
  return found;
}

/** Cursor moves made by the sync itself carry this source and are never reported back. */
const SYNC_SOURCE = "virta.selection-sync";
const LINE_CLASS = "cv-sel-line";
/** Cursor changes coming from the user's own typing or pasting. */
const USER_SOURCES = new Set(["keyboard", "paste", "mouse"]);
/** After edits (typing or remote), the highlight is recomputed once the text settles. */
export const REFRESH_DELAY = 150;

export type SelectionSync = {
  /**
   * Shows the element `vid` as selected: its line is highlighted and, unless the cursor already
   * sits inside it, the cursor moves to its opening tag and the line scrolls into view. The
   * editor never takes the focus. Null clears the highlight.
   */
  show: (vid: string | null) => void;
  dispose: () => void;
};

/**
 * Selection sync between the frame and the HTML editor (04 · Code editor): `show` follows the
 * element selected in the frame, and moving the cursor (click or keys) inside an element reports
 * it through `onCursorElement`. Typing, remote edits and the sync's own moves are not reported.
 */
export function bindSelectionSync(
  monaco: Monaco,
  editor: MonacoEditor.IStandaloneCodeEditor,
  onCursorElement: (tag: VidTag) => void,
): SelectionSync {
  // One parse per document version.
  let cache: { model: MonacoEditor.ITextModel; version: number; tags: VidTag[] } | null = null;
  const tagsOf = (model: MonacoEditor.ITextModel) => {
    const version = model.getVersionId();
    if (cache?.model !== model || cache.version !== version) {
      cache = { model, version, tags: vidTags(model.getValue()) };
    }
    return cache.tags;
  };
  const decorations = editor.createDecorationsCollection();
  let shown: string | null = null;
  /** The frame selected `shown` and the cursor has not been brought to it yet. */
  let reveal = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const highlight = (model: MonacoEditor.ITextModel, tag: VidTag | null) => {
    if (tag === null) {
      decorations.clear();
      return;
    }
    const line = model.getPositionAt(tag.start).lineNumber;
    decorations.set([
      {
        range: new monaco.Range(line, 1, line, 1),
        options: { isWholeLine: true, className: LINE_CLASS },
      },
    ]);
  };

  const listener: IDisposable = editor.onDidChangeCursorPosition((event) => {
    if (event.source === SYNC_SOURCE) return;
    const explicit = event.reason === monaco.editor.CursorChangeReason.Explicit;
    // The user typed or moved the cursor: a frame selection not shown yet no longer moves it.
    if (explicit || USER_SOURCES.has(event.source)) reveal = false;
    if (!explicit) return;
    const model = editor.getModel();
    if (!model) return;
    const tag = vidAtOffset(tagsOf(model), model.getOffsetAt(event.position));
    if (tag === null || tag.vid === shown) return;
    shown = tag.vid;
    highlight(model, tag);
    onCursorElement(tag);
  });

  /** Highlights `shown` where it is now; moves the cursor only for a pending frame selection. */
  const refresh = () => {
    clearTimeout(timer);
    const model = editor.getModel();
    if (!model) return;
    const tags = tagsOf(model);
    const tag = shown === null ? null : vidRange(tags, shown);
    highlight(model, tag);
    if (tag === null || !reveal) return;
    reveal = false;
    const position = editor.getPosition();
    const inside = position ? vidAtOffset(tags, model.getOffsetAt(position)) : null;
    if (inside?.vid === tag.vid) return;
    const target = model.getPositionAt(tag.start);
    editor.setPosition(target, SYNC_SOURCE);
    editor.revealLineInCenterIfOutsideViewport(target.lineNumber);
  };

  const show = (vid: string | null) => {
    shown = vid;
    reveal = vid !== null;
    refresh();
  };

  // Edits move or remove the element, and the source may arrive after the selection: once the
  // text settles, the highlight is recomputed (the cursor moves only for a frame selection that
  // could not be shown yet).
  const content: IDisposable = editor.onDidChangeModelContent(() => {
    if (shown === null) return;
    clearTimeout(timer);
    timer = setTimeout(refresh, REFRESH_DELAY);
  });

  return {
    show,
    dispose() {
      clearTimeout(timer);
      listener.dispose();
      content.dispose();
      decorations.clear();
    },
  };
}
