import { useEffect, useRef, useState } from "react";
import { usePageSource } from "../../collab/usePageSource";
import {
  createFrameHost,
  FRAME_REFERRER_POLICY,
  FRAME_SANDBOX,
  type FrameHost,
  type FrameHostState,
} from "./FrameHost";
import type { FrameEnv } from "./frame-env";
import type { Page } from "@virta/schema";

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
};

/**
 * The live page inside a frame: a sandboxed `srcdoc` iframe fed from the page source subdocument
 * (opened through the pool while mounted) by a `FrameHost`. Board mode: the iframe never takes
 * the pointer or the focus (interaction mode arrives with M1-26).
 */
export function FrameView({ env, sourceDocId, meta, width, height, title, onState }: Props) {
  const { source, openable } = usePageSource(sourceDocId);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [host, setHost] = useState<FrameHost | null>(null);
  const onStateRef = useRef(onState);
  useEffect(() => {
    onStateRef.current = onState;
  });

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const created = createFrameHost({ iframe, compose: env.compose });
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

  // The first synced content loads the document; later edits reload or hot-swap sheets.
  useEffect(() => {
    if (!host || !source || openable !== true) return;
    const push = () => {
      host.update({ source: source.toJSON(), meta });
    };
    push();
    source.doc.on("update", push);
    return () => {
      source.doc.off("update", push);
    };
  }, [host, source, openable, meta]);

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
