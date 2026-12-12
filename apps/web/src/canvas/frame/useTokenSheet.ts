import { readFontFaces } from "@virta/schema/ops";
import {
  generateFontFaces,
  generateStylesCss,
  generateTokenCss,
  htmlAttributes,
  mergeTokenSets,
  readTokenSet,
  type ModeSelection,
} from "@virta/tokens";
import { useMemo, useSyncExternalStore } from "react";
import { linkedLibrariesStore, linkedTokenSets } from "./linked-libraries";
import type { ProjectDocAccessor, TokenSet } from "@virta/schema";

/*
 * The project's token sheet in frames (08 · CSS generation, M3-06): the variables and styles of
 * the project generated once per token change and shared by every frame, which swaps it in
 * without reloading; and the token modes each frame shows, set on its `<html>`. The tokens of
 * linked libraries (M5-14, at the version the project reads them at) are merged in, so their
 * variables are defined and project variables can alias them.
 */

export type TokenSheet = {
  tokens: TokenSet;
  /** Variables (`generateTokenCss`) followed by text, effect and grid styles. */
  css: string;
};

type Store<T> = {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => T;
};

const EMPTY_TOKENS: TokenSet = {
  collections: {},
  textStyles: {},
  effectStyles: {},
  gridStyles: {},
};
const EMPTY_SHEET: TokenSheet = { tokens: EMPTY_TOKENS, css: "" };
const NO_SHEET: Store<TokenSheet> = {
  subscribe: () => () => undefined,
  getSnapshot: () => EMPTY_SHEET,
};

/** Generates the sheet of a token set: variables first, then the styles that use them. */
export function tokenSheetOf(tokens: TokenSet): TokenSheet {
  const variables = generateTokenCss(tokens).css;
  const styles = generateStylesCss(tokens).css;
  return { tokens, css: [variables, styles].filter((part) => part !== "").join("\n") };
}

const sheets = new WeakMap<ProjectDocAccessor, Store<TokenSheet>>();

function sheetStore(project: ProjectDocAccessor): Store<TokenSheet> {
  let store = sheets.get(project);
  if (store) return store;
  let cached: TokenSheet | null = null;
  const fonts = project.library.record("fonts")?.y ?? project.library.y;
  const listeners = new Set<() => void>();
  const linked = linkedLibrariesStore(project);
  let unsubscribeLinked: (() => void) | null = null;
  const handler = () => {
    cached = null;
    for (const listener of [...listeners]) listener();
  };
  store = {
    subscribe: (onChange) => {
      if (listeners.size === 0) {
        project.tokens.y.observeDeep(handler);
        fonts.observeDeep(handler);
        unsubscribeLinked = linked.subscribe(handler);
      }
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) {
          project.tokens.y.unobserveDeep(handler);
          fonts.unobserveDeep(handler);
          unsubscribeLinked?.();
          unsubscribeLinked = null;
          cached = null;
        }
      };
    },
    getSnapshot: () => {
      if (!cached) {
        cached = tokenSheetOf(
          mergeTokenSets(
            readTokenSet(project).tokens,
            linkedTokenSets(linked.getSnapshot()).map((library) => library.tokens),
          ),
        );
        cached.css = [generateFontFaces(readFontFaces(project), (ref) => ref), cached.css]
          .filter(Boolean)
          .join("\n");
      }
      return cached;
    },
  };
  sheets.set(project, store);
  return store;
}

/** The token sheet of `project`, generated once per token change for all its frames. */
export function useTokenSheet(project: ProjectDocAccessor | null): TokenSheet {
  const store = project ? sheetStore(project) : NO_SHEET;
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

type PreviewStore = Store<ModeSelection> & { set: (modes: ModeSelection) => void };

const previews = new WeakMap<ProjectDocAccessor, PreviewStore>();
const NO_MODES: ModeSelection = {};
const NO_PREVIEW: PreviewStore = {
  subscribe: () => () => undefined,
  getSnapshot: () => NO_MODES,
  set: () => undefined,
};

function previewStore(project: ProjectDocAccessor): PreviewStore {
  let store = previews.get(project);
  if (store) return store;
  let modes: ModeSelection = NO_MODES;
  const listeners = new Set<() => void>();
  store = {
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    getSnapshot: () => modes,
    set: (next) => {
      modes = next;
      for (const listener of [...listeners]) listener();
    },
  };
  previews.set(project, store);
  return store;
}

/**
 * The board's "Variables preview" (16 · Themes): the modes frames left on "auto" show, for this
 * session and user. Independent of the UI theme; it is not stored in the project.
 */
export function useTokenPreview(
  project: ProjectDocAccessor | null,
): [ModeSelection, (modes: ModeSelection) => void] {
  const store = project ? previewStore(project) : NO_PREVIEW;
  const modes = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return [modes, store.set];
}

/**
 * The `<html>` token attributes of a frame: its own modes over the board preview, plus the flags
 * of string and boolean variables in those modes.
 */
export function useFrameTokenAttributes(
  project: ProjectDocAccessor | null,
  frameModes: ModeSelection | undefined,
): Readonly<Record<string, string>> {
  const { tokens } = useTokenSheet(project);
  const [preview] = useTokenPreview(project);
  const key = JSON.stringify(frameModes ?? {});
  return useMemo(
    () => htmlAttributes(tokens, { ...preview, ...(JSON.parse(key) as ModeSelection) }),
    [tokens, preview, key],
  );
}
