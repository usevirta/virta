import {
  componentTagNames,
  usedComponentDefinitions,
  type FrameComponentDefinition,
} from "@virta/render/components";
import {
  componentSourceDoc,
  componentSourceDocId,
  renderableComponents,
  type Component,
  type PageSourceDocAccessor,
  type ProjectDocAccessor,
} from "@virta/schema";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { ProjectDocIdContext, SubdocPoolContext } from "../../collab/usePageSource";
import { useYValue, type YObservable } from "../../collab/useYValue";
import { useLinkedLibraries } from "./linked-libraries";
import type { SubdocHandle } from "../../collab/subdoc-pool";
import type * as Y from "yjs";

/** Edits of a component master reach the frames using it after this pause (they then reload). */
export const COMPONENT_UPDATE_DEBOUNCE_MS = 150;

const NONE: readonly FrameComponentDefinition[] = [];
const NO_TAGS: readonly string[] = [];

const sameJson = <T>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Components of the project library, validated (entries come from peers); a tag two components
 * share renders neither (see `renderableComponents`).
 */
const readLibrary = (project: ProjectDocAccessor): Component[] => renderableComponents(project);

/** A whole Y.Doc as something `useYValue` can observe. */
function observeDoc(doc: Y.Doc): YObservable {
  return {
    observeDeep: (handler) => doc.on("update", handler),
    unobserveDeep: (handler) => {
      doc.off("update", handler);
    },
  };
}

/** The source document synced, or will never sync (no access, failure): it is waited for no more. */
function settled(handle: SubdocHandle): boolean {
  const snapshot = handle.connection.getSnapshot();
  return snapshot.openable !== null || snapshot.denied || snapshot.failure !== null;
}

type Loaded = { template: string; css: string; js: string; settled: boolean };
type Held = { release: () => void };

/**
 * The component definitions a frame's page uses (07 · Rendering, M5-03): the components of the
 * project library whose tags appear in the page `html` or `js`, and those their templates or js
 * use in turn. Their source subdocuments (template, css and js), found from the project document
 * id and the component id only (`componentSourceDocId`), are opened through the pool while the
 * frame is mounted; an edit of one of them updates the definitions after
 * `COMPONENT_UPDATE_DEBOUNCE_MS`, so only the frames using that master reload.
 *
 * Returns null while the sources of used components are still syncing (the frame waits, so it
 * loads once with its components), then the definitions; the same empty list for pages that use
 * none. Without a subdocument pool or a project document id no component is loaded. The components
 * of linked workspace libraries (M5-12) come with their sources, at the version the project reads
 * them at (`useLinkedLibraries`); a project component with the same tag wins over them.
 */
export function useComponentDefs(
  project: ProjectDocAccessor | null,
  page: PageSourceDocAccessor | null,
): readonly FrameComponentDefinition[] | null {
  const pool = useContext(SubdocPoolContext);
  const projectDocId = useContext(ProjectDocIdContext);
  const library = useYValue(project?.library.y ?? null, () => readLibrary(project!), sameJson);
  const linked = useLinkedLibraries(project).components;
  const pageDoc = useMemo(() => (page ? observeDoc(page.doc) : null), [page]);
  // Only the set of tag-shaped names matters: typing elsewhere in the page re-renders nothing.
  const pageTags =
    useYValue(
      pageDoc,
      () => [...componentTagNames([page?.get("html") ?? "", page?.get("js") ?? ""])].sort(),
      sameJson,
    ) ?? NO_TAGS;
  /** Sources of the held components, by source document id. */
  const [sources, setSources] = useState<Readonly<Record<string, Loaded>>>({});
  const held = useRef(new Map<string, Held>());

  // Definitions with the templates loaded so far; the walk widens as more sources load.
  const used = useMemo(() => {
    if (pool === null || projectDocId === null) return [];
    if (pageTags.length === 0) return [];
    const own = (library ?? []).map((component) => {
      const sourceDocId = componentSourceDocId(projectDocId, component.id);
      return {
        sourceDocId,
        tag: component.tag,
        props: component.props,
        slots: component.slots,
        ...(component.variants === undefined ? {} : { variants: component.variants }),
        encapsulation: component.encapsulation,
        template: sources[sourceDocId]?.template ?? "",
        css: sources[sourceDocId]?.css ?? "",
        js: sources[sourceDocId]?.js ?? "",
      };
    });
    const fromLinks = linked.map((component) => ({
      sourceDocId: null,
      tag: component.tag,
      props: component.props,
      slots: component.slots,
      ...(component.variants === undefined ? {} : { variants: component.variants }),
      encapsulation: component.encapsulation,
      template: component.template,
      css: component.css,
      js: component.js,
    }));
    // The first definition of a tag is used: the project's own components come first.
    return usedComponentDefinitions<(typeof own)[number] | (typeof fromLinks)[number]>(
      [...own, ...fromLinks],
      pageTags,
    );
  }, [pool, projectDocId, library, linked, pageTags, sources]);
  const ready = used.every(
    (definition) =>
      definition.sourceDocId === null || sources[definition.sourceDocId]?.settled === true,
  );

  // Hold the sources of the used components and follow their edits and sync status.
  const wanted = used.flatMap((definition) => definition.sourceDocId ?? []).join(" ");
  useEffect(() => {
    if (pool === null) return;
    const ids = new Set(wanted === "" ? [] : wanted.split(" "));
    const map = held.current;
    for (const [id, entry] of map) {
      if (ids.has(id)) continue;
      entry.release();
      map.delete(id);
    }
    for (const id of ids) {
      if (map.has(id)) continue;
      const handle = pool.acquire(id);
      let doc = handle.doc;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const read = () => {
        timer = null;
        const source = componentSourceDoc(handle.doc);
        const loaded = {
          template: source.get("template"),
          css: source.get("css"),
          js: source.get("js"),
          settled: settled(handle),
        };
        setSources((current) =>
          sameJson(current[id], loaded) ? current : { ...current, [id]: loaded },
        );
      };
      const later = () => {
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(read, COMPONENT_UPDATE_DEBOUNCE_MS);
      };
      doc.on("update", later);
      const unsubscribe = handle.connection.subscribe(() => {
        // The pool reopens a document whose local edits were rejected: follow the new one.
        if (handle.doc !== doc) {
          doc.off("update", later);
          doc = handle.doc;
          doc.on("update", later);
        }
        read();
      });
      read();
      map.set(id, {
        release: () => {
          if (timer !== null) clearTimeout(timer);
          doc.off("update", later);
          unsubscribe();
          handle.release();
        },
      });
    }
  }, [pool, wanted]);

  // Released when the frame unmounts.
  useEffect(() => {
    const map = held.current;
    return () => {
      for (const entry of map.values()) entry.release();
      map.clear();
    };
  }, []);

  const key = ready
    ? JSON.stringify(used.map(({ sourceDocId: _, ...definition }) => definition))
    : null;
  return useMemo(
    () =>
      key === null ? null : key === "[]" ? NONE : (JSON.parse(key) as FrameComponentDefinition[]),
    [key],
  );
}
