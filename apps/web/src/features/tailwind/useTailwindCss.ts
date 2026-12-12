import { componentSourceDocId, Page, readComponents, type ProjectDocAccessor } from "@virta/schema";
import { hasTailwindImport, readTailwindImportCss } from "@virta/schema/ops";
import { useContext, useSyncExternalStore } from "react";
import { ProjectDocIdContext, SubdocPoolContext } from "../../collab/usePageSource";
import type { CompileResult } from "./protocol";
import type { SubdocPool } from "../../collab/subdoc-pool";

const empty = { css: "", warnings: [] as string[], error: "", utilities: [] as string[] };
const idle = { subscribe: () => () => {}, getSnapshot: () => empty, compile: () => {} };

export function createTailwindStore(
  project: ProjectDocAccessor,
  pool: SubdocPool | null,
  root: string | null,
) {
  let state = empty;
  let worker: Worker | null = null;
  let timer: ReturnType<typeof setTimeout>;
  let revision = 0;
  let config = "";
  let catalogConfig: string | null = null;
  const listeners = new Set<() => void>();
  const sources = new Map<string, { read: () => string; close: () => void }>();
  const notify = () => listeners.forEach((listener) => listener());
  const compile = () => {
    clearTimeout(timer);
    worker?.postMessage({
      revision: ++revision,
      config,
      includeUtilities: catalogConfig !== config,
      sources: [...sources.values()].map((s) => s.read()),
    });
  };
  const schedule = () => {
    revision++;
    clearTimeout(timer);
    timer = setTimeout(compile, 160);
  };
  const stop = () => {
    clearTimeout(timer);
    revision++;
    catalogConfig = null;
    worker?.terminate();
    worker = null;
    for (const source of sources.values()) source.close();
    sources.clear();
    state = empty;
  };
  const refresh = () => {
    if (!hasTailwindImport(project)) {
      stop();
      notify();
      return;
    }
    config = readTailwindImportCss(project);
    if (!worker) {
      worker = new Worker(new URL("./tailwind.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<CompileResult>) => {
        if (data.revision !== revision) return;
        if (data.utilities) catalogConfig = config;
        state = {
          css: data.css ?? state.css,
          warnings: data.warnings,
          error: data.error ?? "",
          utilities: data.utilities ?? state.utilities,
        };
        notify();
      };
      worker.onerror = (event) => {
        state = { ...state, error: event.message };
        notify();
      };
    }
    const wanted = new Map<string, string>();
    for (const id of project.pages.ids()) {
      const page = Page.safeParse(project.pages.get(id)).data;
      if (page) wanted.set(page.sourceDocId, "html");
    }
    if (root)
      for (const c of readComponents(project))
        wanted.set(componentSourceDocId(root, c.id), "template");
    for (const [id, source] of sources) {
      if (!wanted.has(id)) {
        source.close();
        sources.delete(id);
      }
    }
    if (pool)
      for (const [id, field] of wanted) {
        if (sources.has(id)) continue;
        const handle = pool.acquire(id);
        let text = handle.doc.getText(field);
        text.observe(schedule);
        const unsubscribe = handle.connection.subscribe(() => {
          const next = handle.doc.getText(field);
          if (next === text) return;
          text.unobserve(schedule);
          text = next;
          text.observe(schedule);
          schedule();
        });
        sources.set(id, {
          read: () => text.toJSON(),
          close() {
            unsubscribe();
            text.unobserve(schedule);
            handle.release();
          },
        });
      }
    schedule();
  };
  const watched = [project.imports.y, project.pages.y, project.library.y];
  return {
    compile,
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (listeners.size === 1) {
        watched.forEach((y) => y.observeDeep(refresh));
        refresh();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          watched.forEach((y) => y.unobserveDeep(refresh));
          stop();
        }
      };
    },
  };
}

type Store = ReturnType<typeof createTailwindStore>;
const stores = new WeakMap<
  ProjectDocAccessor,
  { pool: SubdocPool | null; root: string | null; store: Store }
>();

export function useTailwindCss(project: ProjectDocAccessor | null) {
  const pool = useContext(SubdocPoolContext);
  const root = useContext(ProjectDocIdContext);
  let current = project ? stores.get(project) : undefined;
  if (project && (!current || current.pool !== pool || current.root !== root)) {
    current = { pool, root, store: createTailwindStore(project, pool, root) };
    stores.set(project, current);
  }
  const store = current?.store ?? idle;
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { ...state, compile: store.compile };
}
