import * as Y from "yjs";
import { z } from "zod";
import type * as MonacoApi from "monaco-editor";
import type { editor as MonacoEditor, IDisposable } from "monaco-editor";
import type { Awareness } from "y-protocols/awareness";

type Monaco = typeof MonacoApi;

/** Collaborator color tokens a cursor may use (16 · collaborators). */
export const PresenceColor = z.enum(["me", "c1", "c2", "c3"]);
export type PresenceColor = z.infer<typeof PresenceColor>;

/** Who this client is in the source document's awareness. */
export type Presence = { name: string; color: PresenceColor };

/** Awareness state of a peer, validated: it comes from other clients. */
const PeerState = z.object({
  user: z.object({ name: z.string().trim().min(1).max(120), color: PresenceColor }),
  selection: z.object({ anchor: z.unknown(), head: z.unknown() }),
});

/** A relative position as JSON, or null when the value is not one. */
function relative(value: unknown): Y.RelativePosition | null {
  if (typeof value !== "object" || value === null) return null;
  try {
    return Y.createRelativePositionFromJSON(value);
  } catch {
    return null;
  }
}

type CursorLabel = MonacoEditor.IContentWidget & {
  node: HTMLElement;
  position: MonacoEditor.IContentWidgetPosition;
};

export type RemoteCursor = {
  clientId: number;
  name: string;
  color: PresenceColor;
  anchor: number;
  head: number;
};

/** The cursors of other clients inside `text`, as absolute indices. */
export function remoteCursors(awareness: Awareness, text: Y.Text): RemoteCursor[] {
  const doc = text.doc;
  if (doc === null) return [];
  const cursors: RemoteCursor[] = [];
  awareness.getStates().forEach((state, clientId) => {
    if (clientId === awareness.clientID) return;
    const parsed = PeerState.safeParse(state);
    if (!parsed.success) return;
    const anchorPos = relative(parsed.data.selection.anchor);
    const headPos = relative(parsed.data.selection.head);
    if (anchorPos === null || headPos === null) return;
    const anchor = Y.createAbsolutePositionFromRelativePosition(anchorPos, doc);
    const head = Y.createAbsolutePositionFromRelativePosition(headPos, doc);
    if (anchor === null || head === null || anchor.type !== text || head.type !== text) return;
    cursors.push({
      clientId,
      name: parsed.data.user.name,
      color: parsed.data.user.color,
      anchor: anchor.index,
      head: head.index,
    });
  });
  return cursors;
}

/**
 * Shares this editor's cursor through awareness while `presence` is set (the lock holder: in v1
 * only the active editor's cursor is shown, 04 · Code editor), and renders the cursors of the
 * other clients with a name label (16 · Accessibility: collaborators carry their name).
 */
export function bindRemoteCursors(
  monaco: Monaco,
  editor: MonacoEditor.IStandaloneCodeEditor,
  text: Y.Text,
  awareness: Awareness,
): { setPresence: (presence: Presence | null) => void; dispose: () => void } {
  const decorations = editor.createDecorationsCollection();
  const labels = new Map<number, CursorLabel>();
  let presence: Presence | null = null;

  const publish = () => {
    const model = editor.getModel();
    const selection = editor.getSelection();
    if (presence === null || model === null || selection === null) {
      if (awareness.getLocalState()?.["selection"] != null)
        awareness.setLocalStateField("selection", null);
      return;
    }
    let anchor = model.getOffsetAt(selection.getStartPosition());
    let head = model.getOffsetAt(selection.getEndPosition());
    if (selection.getDirection() === monaco.SelectionDirection.RTL) [anchor, head] = [head, anchor];
    awareness.setLocalStateField("user", presence);
    const json = (index: number): unknown =>
      Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index));
    awareness.setLocalStateField("selection", { anchor: json(anchor), head: json(head) });
  };

  const render = () => {
    const model = editor.getModel();
    if (model === null) return;
    const cursors = remoteCursors(awareness, text);
    decorations.set(
      cursors.flatMap((cursor) => {
        const start = model.getPositionAt(Math.min(cursor.anchor, cursor.head));
        const end = model.getPositionAt(Math.max(cursor.anchor, cursor.head));
        const head = model.getPositionAt(cursor.head);
        const caret = {
          range: new monaco.Range(head.lineNumber, head.column, head.lineNumber, head.column),
          options: { beforeContentClassName: `cv-rcaret cv-rcaret--${cursor.color}` },
        };
        if (cursor.anchor === cursor.head) return [caret];
        return [
          {
            range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
            options: { className: `cv-rsel cv-rsel--${cursor.color}` },
          },
          caret,
        ];
      }),
    );
    const seen = new Set<number>();
    for (const cursor of cursors) {
      seen.add(cursor.clientId);
      const position = model.getPositionAt(cursor.head);
      const preference = [
        monaco.editor.ContentWidgetPositionPreference.ABOVE,
        monaco.editor.ContentWidgetPositionPreference.BELOW,
      ];
      let label = labels.get(cursor.clientId);
      const added = label === undefined;
      if (label === undefined) {
        const node = document.createElement("span");
        const widget: CursorLabel = {
          node,
          position: { position, preference },
          getId: () => `virta.cursor.${cursor.clientId}`,
          getDomNode: () => node,
          getPosition: () => widget.position,
        };
        label = widget;
        labels.set(cursor.clientId, widget);
      }
      label.node.textContent = cursor.name;
      label.node.className = `cv-rlabel cv-rlabel--${cursor.color}`;
      label.position = { position, preference };
      if (added) editor.addContentWidget(label);
      else editor.layoutContentWidget(label);
    }
    for (const [clientId, label] of labels) {
      if (seen.has(clientId)) continue;
      editor.removeContentWidget(label);
      labels.delete(clientId);
    }
  };

  const disposables: IDisposable[] = [
    editor.onDidChangeCursorSelection(publish),
    editor.onDidChangeModelContent(render),
  ];
  awareness.on("change", render);
  render();

  return {
    setPresence: (next) => {
      presence = next;
      publish();
    },
    dispose: () => {
      for (const disposable of disposables) disposable.dispose();
      awareness.off("change", render);
      presence = null;
      publish();
      for (const label of labels.values()) editor.removeContentWidget(label);
      labels.clear();
      decorations.clear();
    },
  };
}
