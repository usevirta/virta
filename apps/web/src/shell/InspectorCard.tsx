import { useEffect, useState, useSyncExternalStore, type CSSProperties } from "react";
import { useT } from "../i18n/hooks";
import { cx, Layer } from "../ui";
import { placeInspectorCard } from "./inspector-placement";
import { InspectorHost } from "./InspectorHost";
import { useShell, useShellState } from "./shell-context";
import { inspectorCardVisible } from "./shell-store";

function subscribeResize(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => {
    window.removeEventListener("resize", onChange);
  };
}

const DEFAULT_HEIGHT = 420;

/**
 * Focus: the inspector as a card next to the selection, joined to it by a dashed connector, kept
 * inside the viewport. Closed with its close button or Esc; a new selection brings it back.
 */
export function InspectorCard() {
  const t = useT("common");
  const { store } = useShell();
  const visible = useShellState(inspectorCardVisible);
  const selectionAnchor = useShellState((state) => state.inspectorAnchor);
  const pinned = useShellState((state) => state.inspectorPinned);
  const anchor = pinned ? null : selectionAnchor;
  const width = useSyncExternalStore(subscribeResize, () => window.innerWidth);
  const height = useSyncExternalStore(subscribeResize, () => window.innerHeight);
  const [card, setCard] = useState<HTMLElement | null>(null);
  const [contentHeight, setContentHeight] = useState(DEFAULT_HEIGHT);

  useEffect(() => {
    if (!card) return;
    const observer = new ResizeObserver(() => {
      setContentHeight(card.scrollHeight);
    });
    observer.observe(card);
    return () => {
      observer.disconnect();
    };
  }, [card]);

  const placed = placeInspectorCard(anchor, { width, height }, contentHeight);
  const style: CSSProperties = {
    transform: `translate(${Math.round(placed.x)}px, ${Math.round(placed.y)}px)`,
    maxHeight: placed.maxHeight,
  };
  const connector = visible ? placed.connector : null;

  return (
    <>
      {connector ? (
        <div
          className={cx("fc-nub", placed.side === "left" && "is-left")}
          aria-hidden="true"
          style={{
            transform: `translate(${Math.round(connector.x)}px, ${Math.round(connector.y)}px)`,
            width: Math.round(connector.width),
          }}
        />
      ) : null}
      {visible ? (
        <Layer
          ref={setCard}
          className="fc-card is-open"
          role="region"
          aria-label={t("shell.inspector")}
          style={style}
          onDismiss={() => {
            store.setInspectorOpen(false);
          }}
          onPointerDownOutside={(event) => {
            event.preventDefault();
          }}
          onFocusOutside={(event) => {
            event.preventDefault();
          }}
        >
          <InspectorHost floating />
        </Layer>
      ) : (
        <div className="fc-card" style={style} inert aria-hidden="true">
          <InspectorHost floating />
        </div>
      )}
    </>
  );
}
