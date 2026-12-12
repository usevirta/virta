import { useSyncExternalStore } from "react";
import type { VisualEdit } from "../../editor/visual/apply";
import type { ResolvedInstance } from "../../editor/visual/useInstance";
import type { VisualElement } from "../../editor/visual/useSelectedElement";

/*
 * The pending choice of 07 · Edit from instance: an edit of an element a component instance
 * expands to (or the Detach button of the instance) waits here until the user picks where it
 * goes in `InstanceEditDialog`. Nothing is written before; Cancel drops it.
 */

/** Where the change goes: the master, a new component for this instance, or a detached copy. */
export type InstanceEditMode = "apply" | "new" | "detach";

export type InstanceEditRequest = {
  instance: ResolvedInstance;
  /** The selection the edit came from (its write paths, breakpoint and page lock). */
  element: VisualElement;
  /** The held edit, for the element of `instance.templateVid`; null from the Detach button. */
  edit: VisualEdit | null;
  /** The choice selected first. */
  mode: InstanceEditMode;
};

let current: InstanceEditRequest | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

export const instanceEdits = {
  /** Holds a request (replacing a pending one) and opens the dialog. */
  request: (request: InstanceEditRequest): void => {
    current = request;
    emit();
  },
  /** Drops the pending request: nothing is written. */
  close: (): void => {
    if (current === null) return;
    current = null;
    emit();
  },
  get: (): InstanceEditRequest | null => current,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/** The pending request, or null. */
export function useInstanceEditRequest(): InstanceEditRequest | null {
  return useSyncExternalStore(instanceEdits.subscribe, instanceEdits.get, instanceEdits.get);
}

const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
const INDENT = "  ";

/**
 * Markup laid out one element per line, indented by depth, for reading only (the Expanded HTML
 * block): an element holding only text stays on one line. Whitespace is not kept as written.
 */
export function prettyHtml(html: string): string {
  const tokens = html
    .split(/(<[^>]*>)/)
    .map((token) => (token.startsWith("<") ? token : token.trim()))
    .filter((token) => token !== "");
  const lines: string[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const pad = (level: number) => INDENT.repeat(Math.max(level, 0));
    if (token.startsWith("</")) {
      depth--;
      lines.push(pad(depth) + token);
      continue;
    }
    if (!token.startsWith("<")) {
      lines.push(pad(depth) + token);
      continue;
    }
    const name = /^<([A-Za-z][A-Za-z0-9-]*)/.exec(token)?.[1]?.toLowerCase();
    if (!name || VOID_ELEMENTS.has(name) || token.endsWith("/>")) {
      lines.push(pad(depth) + token);
      continue;
    }
    if (tokens[i + 1]?.toLowerCase() === `</${name}>`) {
      lines.push(pad(depth) + token + tokens[i + 1]!);
      i += 1;
      continue;
    }
    const [text, close] = [tokens[i + 1], tokens[i + 2]];
    if (text !== undefined && !text.startsWith("<") && close?.toLowerCase() === `</${name}>`) {
      lines.push(pad(depth) + token + text + close);
      i += 2;
      continue;
    }
    lines.push(pad(depth) + token);
    depth++;
  }
  return lines.join("\n");
}
