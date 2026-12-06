import { useEffect, useMemo, useRef, useState } from "react";
import { usePageSource } from "../../collab/usePageSource";
import {
  createFrameHost,
  FRAME_REFERRER_POLICY,
  FRAME_SANDBOX,
  type FrameDocumentInput,
  type FrameHost,
  type FrameHostState,
} from "./FrameHost";
import type { FrameEnv } from "./frame-env";
import type { ThumbnailSlot } from "./thumbnail-cache";
import type { Page } from "@virta/schema";

/**
 * What one capture request is for: the slot at the size the iframe had when it was made, and the
 * page source the iframe must be showing (`documentId`).
 */
type CaptureTarget = { slot: ThumbnailSlot; width: number; height: number; documentId: string };

type Props = {
  env: FrameEnv;
  sourceDocId: string;
  meta: Page["meta"];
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
};

/**
 * The live page inside a frame: a sandboxed `srcdoc` iframe fed from the page source subdocument
 * (opened through the pool while mounted) by a `FrameHost`. Board mode: the iframe never takes
 * the pointer or the focus (interaction mode arrives with M1-26). Thumbnails are captured for the
 * slot and size shown: a new slot or size asks again once the document settles.
 */
export function FrameView({
  env,
  sourceDocId,
  meta,
  width,
  height,
  title,
  onState,
  thumbnailSlot = null,
  onThumbnail,
}: Props) {
  const { source, openable } = usePageSource(sourceDocId);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [host, setHost] = useState<FrameHost<CaptureTarget> | null>(null);
  const onStateRef = useRef(onState);
  const onThumbnailRef = useRef(onThumbnail);
  useEffect(() => {
    onStateRef.current = onState;
    onThumbnailRef.current = onThumbnail;
  });

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const created = createFrameHost<CaptureTarget>({
      iframe,
      compose: env.compose,
      // The slot comes with the request, never from the current render.
      onThumbnail: (image, input, target) => {
        onThumbnailRef.current?.(target.slot, image, input);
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
  }, [env]);

  const captureTarget = useMemo(
    () => (thumbnailSlot ? { slot: thumbnailSlot, width, height, documentId: sourceDocId } : null),
    [thumbnailSlot, width, height, sourceDocId],
  );
  useEffect(() => {
    host?.setCaptureTarget(captureTarget);
  }, [host, captureTarget]);

  // The first synced content loads the document; later edits reload or hot-swap sheets.
  useEffect(() => {
    if (!host || !source || openable !== true) return;
    const push = () => {
      host.update({ source: source.toJSON(), meta }, sourceDocId);
    };
    push();
    source.doc.on("update", push);
    return () => {
      source.doc.off("update", push);
    };
  }, [host, source, openable, meta, sourceDocId]);

  return (
    <iframe
      ref={iframeRef}
      className="fr-iframe"
      title={title}
      sandbox={FRAME_SANDBOX}
      referrerPolicy={FRAME_REFERRER_POLICY}
      tabIndex={-1}
      inert
      style={{ width, height }}
    />
  );
}
