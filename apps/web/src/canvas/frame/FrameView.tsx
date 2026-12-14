import { assetRefKey, collectAssetRefs, type AssetReference } from "@virta/render/assets";
import { usedComponentDefinitions, type FrameComponentDefinition } from "@virta/render/components";
import { iconReferences } from "@virta/render/icons";
import { renderTemplate } from "@virta/render/template";
import { useImperativeHandle, type Ref, useEffect, useMemo, useRef, useState } from "react";
import { usePageSource } from "../../collab/usePageSource";
import { useIconSets } from "../../features/icons/use-icon-sets";
import { importReferences, useFrameImports } from "../../features/imports/useFrameImports";
import { cx } from "../../ui";
import {
  createFrameHost,
  FRAME_REFERRER_POLICY,
  FRAME_SANDBOX,
  type FrameDocumentInput,
  type FrameHost,
  type FrameHostState,
  type FrameHostOptions,
  type InspectTarget,
  type SelectedElement,
} from "./FrameHost";
import { useAssetResolver } from "./useAssetResolver";
import { useComponentDefs } from "./useComponentDefs";
import type { FrameEnv } from "./frame-env";
import type { FrameMode, FrameModeState } from "./frame-mode";
import type { ThumbnailSlot } from "./thumbnail-cache";
import type { FrameSnapshot } from "@virta/render/parts";
import type { Flow, NodeId, Page, ProjectDocAccessor } from "@virta/schema";

/**
 * The asset references of each component definition, collected once per definition object:
 * the definitions stay the same objects until their sources change, while frames collect again
 * on every answer the project's store gets.
 */
const componentRefs = new WeakMap<FrameComponentDefinition, AssetReference[]>();

function referencesOfComponents(
  definitions: readonly FrameComponentDefinition[],
): AssetReference[] {
  return definitions.flatMap((definition) => {
    let references = componentRefs.get(definition);
    if (!references) {
      references = collectAssetRefs({ components: [definition] });
      componentRefs.set(definition, references);
    }
    return references;
  });
}

/**
 * What one capture request is for: the slot at the size the iframe had when it was made, and the
 * page source the iframe must be showing (`documentId`).
 */
type CaptureTarget = { slot: ThumbnailSlot; width: number; height: number; documentId: string };

type Props = {
  stopRequested?: boolean;
  env: FrameEnv;
  /** The project whose library components the page may use; none renders no components. */
  project?: ProjectDocAccessor;
  sourceDocId: string;
  meta: Page["meta"];
  allowFrames: boolean;
  /** Values for the placeholders of a template page (03 · Template pages); null for none. */
  dataset?: FrameDocumentInput["dataset"];
  /** The snapshot replayed after every load; none for no replay. */
  snapshot?: FrameSnapshot;
  /** The project's token sheet, swapped in without a reload when it changes. */
  tokensCss?: string;
  tailwindCss?: string;
  /** Token attributes of the frame `<html>` (modes, flags), set without a reload. */
  htmlAttributes?: Readonly<Record<string, string>>;
  /** Iframe size in board units: the viewport width and the rendered height. */
  width: number;
  height: number;
  /** Accessible name of the iframe. */
  title: string;
  onState: (state: FrameHostState) => void;
  /** What the frame shows, for its thumbnails; null captures none. */
  thumbnailSlot?: ThumbnailSlot | null;
  /**
   * Receives each thumbnail with the slot its capture was requested for, which may no longer be
   * the one shown (see `FrameHost.setCaptureTarget`).
   */
  onThumbnail?: (slot: ThumbnailSlot, image: string, input: FrameDocumentInput) => void;
  /** How the frame is used (03 · Frame modes); `board` by default. */
  mode?: FrameMode;
  prototype?: { frameId: NodeId; flows: readonly Flow[] };
  commentRef?: Ref<FrameHost["commentAt"] | null>;
  smartRef?: Ref<FrameHost["collectSmart"] | null>;
  onPrototypeEvent?: FrameHostOptions["onPrototypeEvent"];
  /** In edit mode, the point (document pixels) whose element should be selected. */
  pick?: FrameModeState["pick"];
  onElementSelected?: (element: SelectedElement) => void;
  /** Escape pressed inside the frame while it has the keys. */
  onEscape?: () => void;
  /** Keep the rect map in the state current in every mode (prototype arrows). */
  trackRects?: boolean | "all";
  /** The element whose rendered state is kept in the state (`inspected`); null for none. */
  inspect?: InspectTarget | null;
};

/**
 * A FrameHost feeds the sandboxed iframe from the page source subdocument, opened through the
 * pool while mounted. Pages that allow nested frames use the render origin shell when available.
 * Switching between the shell and `srcdoc` replaces both the iframe and its host so the previous
 * document cannot participate in the new handshake. In board mode the iframe never takes
 * the pointer or the focus; in interaction and edit mode it takes both, and interaction mode
 * focuses it so keys go to the page. Thumbnails are captured for the slot and size shown: a new
 * slot or size asks again once the document settles.
 */
export function FrameView({
  stopRequested = false,
  env,
  project,
  sourceDocId,
  meta,
  allowFrames,
  dataset = null,
  snapshot,
  tokensCss,
  tailwindCss,
  htmlAttributes,
  width,
  height,
  title,
  onState,
  thumbnailSlot = null,
  onThumbnail,
  mode = "board",
  prototype,
  commentRef,
  smartRef,
  onPrototypeEvent,
  pick = null,
  onElementSelected,
  onEscape,
  trackRects = false,
  inspect = null,
}: Props) {
  const sets = useIconSets(project ?? null);
  const iconRefs = useMemo(() => iconReferences(sets), [sets]);
  const { source, openable } = usePageSource(sourceDocId);
  // Null while the sources of the components the page uses sync: the document waits for them.
  const components = useComponentDefs(project ?? null, source);
  // The project's CSS and ESM imports, loaded by the frame only.
  const { imports, importAllowlist } = useFrameImports(project ?? null);
  // Bumped whenever a signed asset URL is answered, refreshed or invalidated.
  const { store: assetUrls, version: assetsVersion } = useAssetResolver();
  // This frame, as a user of the project's asset URLs.
  const [assetConsumer] = useState(() => ({}));
  useEffect(() => {
    if (!assetUrls) return;
    return () => {
      assetUrls.release(assetConsumer);
    };
  }, [assetUrls, assetConsumer]);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const shellUrl = allowFrames ? env.shellUrl : null;
  const [host, setHost] = useState<FrameHost<CaptureTarget> | null>(null);
  const onStateRef = useRef(onState);
  const onThumbnailRef = useRef(onThumbnail);
  const onElementSelectedRef = useRef(onElementSelected);
  const prototypeEventRef = useRef(onPrototypeEvent);
  const onEscapeRef = useRef(onEscape);
  useEffect(() => {
    prototypeEventRef.current = onPrototypeEvent;
    onStateRef.current = onState;
    onThumbnailRef.current = onThumbnail;
    onElementSelectedRef.current = onElementSelected;
    onEscapeRef.current = onEscape;
  });

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const created = createFrameHost<CaptureTarget>({
      iframe,
      shellUrl,
      compose: env.compose,
      // The slot comes with the request, never from the current render.
      onThumbnail: (image, input, target) => {
        onThumbnailRef.current?.(target.slot, image, input);
      },
      onPrototypeEvent: (event) => prototypeEventRef.current?.(event),
      onElementSelected: (element) => {
        if (element.menu) {
          const rect = iframe.getBoundingClientRect();
          const scale = rect.width / (iframe.offsetWidth || 1);
          element = {
            ...element,
            menu: {
              ...element.menu,
              x: rect.left + element.menu.x * scale,
              y: rect.top + element.menu.y * scale,
            },
          };
        }
        onElementSelectedRef.current?.(element);
      },
      onEscape: () => {
        onEscapeRef.current?.();
      },
    });
    const unsubscribe = created.subscribe(() => {
      onStateRef.current(created.getState());
    });
    setHost(created);
    return () => {
      unsubscribe();
      created.dispose();
      setHost(null);
    };
  }, [env, shellUrl]);

  useImperativeHandle(commentRef, () => host?.commentAt ?? (() => Promise.resolve(null)), [host]);
  useImperativeHandle(smartRef, () => host?.collectSmart ?? (() => Promise.resolve([])), [host]);
  const prototypeFlows = prototype?.flows;
  const prototypeFrameId = prototype?.frameId;
  useEffect(() => {
    host?.setPrototype(
      prototypeFlows
        ? prototypeFlows
            .filter((f) => f.from.frameId === prototypeFrameId)
            .map((f) => ({ flowId: f.id, vid: f.from.vid, trigger: f.trigger, ...f.triggerParams }))
        : null,
    );
  }, [host, prototypeFrameId, prototypeFlows]);
  useEffect(() => {
    if (stopRequested) host?.stopRecording();
  }, [stopRequested, host]);

  const captureTarget = useMemo(
    () => (thumbnailSlot ? { slot: thumbnailSlot, width, height, documentId: sourceDocId } : null),
    [thumbnailSlot, width, height, sourceDocId],
  );
  useEffect(() => {
    host?.setCaptureTarget(captureTarget);
  }, [host, captureTarget]);

  useEffect(() => {
    host?.setMode(mode);
    if (mode === "interact") iframeRef.current?.focus();
  }, [host, mode]);

  useEffect(() => {
    if (host && pick) host.selectAt(pick);
  }, [host, pick]);

  useEffect(() => {
    host?.setTrackRects(trackRects);
  }, [host, trackRects]);

  useEffect(() => {
    host?.inspect(inspect);
  }, [host, inspect]);

  // An edit that starts using a component schedules a reload before its source is known to be
  // loading: drop it, the reload with the definition follows once the source syncs.
  useEffect(() => {
    if (components === null) host?.cancelReload();
  }, [host, components]);

  // The first synced content loads the document; later edits reload or hot-swap sheets. The
  // `asset://` references are signed first: the document waits for an answer for each (a pending
  // asset is left as written and asked again). A new answer reloads the frame, or only swaps the
  // sheets when the reference is in no other part of the document.
  useEffect(() => {
    if (!host || !source || openable !== true || components === null) return;
    const push = () => {
      const json = source.toJSON();
      const input: FrameDocumentInput = {
        source: json,
        iconRefs,
        meta,
        allowFrames: !!shellUrl,
        dataset,
        snapshot,
        components,
        tailwindCss: tailwindCss ?? "",
        ...(tokensCss === undefined ? {} : { tokensCss }),
        ...(htmlAttributes ? { htmlAttributes } : {}),
        ...(imports.length > 0 ? { imports } : {}),
        ...(importAllowlist.length > 0 ? { importAllowlist } : {}),
      };
      if (assetUrls) {
        const html = dataset ? renderTemplate(json.html, dataset) : json.html;
        // References in the markup, meta and components are part of the document: a new answer
        // reloads it. Those only in the page sheets are swapped in with the sheets.
        const byKey = (references: AssetReference[]) =>
          new Map(references.map((reference) => [assetRefKey(reference), reference]));
        const document = byKey([
          ...Object.values(iconRefs).map((id) => ({ kind: "id" as const, id })),
          ...collectAssetRefs({ html, meta }),
          ...referencesOfComponents(usedComponentDefinitions(components, [json.html, json.js])),
          ...importReferences(imports),
        ]);
        const documentRefs = [...document.values()];
        const sheetRefs = collectAssetRefs({
          css: [json.css, json.managedCss, tailwindCss ?? "", tokensCss ?? ""],
        });
        const references = [...byKey([...documentRefs, ...sheetRefs]).values()];
        assetUrls.use(assetConsumer, references);
        if (references.length > 0) {
          if (!assetUrls.settled(references)) return;
          input.resolveAsset = assetUrls.resolve;
          if (documentRefs.length > 0) input.assets = assetUrls.keyOf(documentRefs);
        }
      }
      host.update(input, sourceDocId);
    };
    push();
    source.doc.on("update", push);
    return () => {
      source.doc.off("update", push);
    };
  }, [
    host,
    source,
    openable,
    meta,
    shellUrl,
    dataset,
    snapshot,
    components,
    tokensCss,
    tailwindCss,
    htmlAttributes,
    imports,
    importAllowlist,
    sourceDocId,
    assetUrls,
    iconRefs,
    assetsVersion,
    assetConsumer,
  ]);

  return (
    <iframe
      key={shellUrl ?? "srcdoc"}
      ref={iframeRef}
      className={cx("fr-iframe", (prototype || mode !== "board") && "fr-iframe--active")}
      title={title}
      sandbox={FRAME_SANDBOX}
      referrerPolicy={FRAME_REFERRER_POLICY}
      tabIndex={!prototype && mode === "board" ? -1 : 0}
      inert={!prototype && mode === "board"}
      style={{ width, height }}
    />
  );
}
