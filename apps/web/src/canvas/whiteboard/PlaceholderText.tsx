import { NodeId, WireframeMeta } from "@virta/schema";
import { placeholderSamples } from "@virta/schema/placeholders";
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Y from "yjs";
import { useYValue } from "../../collab/useYValue";
import { Tooltip, TOOLTIP_DELAY_MS } from "../../ui";

function Sample({ raw, value }: { raw: string; value: string }) {
  const ref = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let timer: number;
    const enter = () => {
      timer = window.setTimeout(() => setOpen(true), TOOLTIP_DELAY_MS);
    };
    const leave = () => {
      clearTimeout(timer);
      setOpen(false);
    };
    element.addEventListener("sample-enter", enter);
    element.addEventListener("sample-leave", leave);
    return () => {
      clearTimeout(timer);
      element.removeEventListener("sample-enter", enter);
      element.removeEventListener("sample-leave", leave);
    };
  }, []);
  return (
    <Tooltip open={open} content={<span className="wb-sample">{value}</span>}>
      <mark
        className="wb-placeholder"
        data-sample=""
        tabIndex={0}
        ref={ref}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        {raw}
      </mark>
    </Tooltip>
  );
}

export function PlaceholderText({ text, section }: { text: string; section: Y.Map<unknown> }) {
  // Datasets are replaced as a single field. Ignore brief and proposal edits.
  const rawDataset = useYValue(section, () => {
    const meta = section.get("wireframe");
    if (meta instanceof Y.Map) return meta.get("dataset") as unknown;
    return meta && typeof meta === "object" && "dataset" in meta ? meta.dataset : undefined;
  });
  const dataset = WireframeMeta.shape.dataset.safeParse(rawDataset).data;
  const parts: ReactNode[] = [];
  let from = 0;
  for (const { start, end, sample } of placeholderSamples(text, dataset)) {
    const raw = text.slice(start, end);
    parts.push(
      text.slice(from, start),
      sample === undefined ? (
        <mark key={start} className="wb-placeholder">
          {raw}
        </mark>
      ) : (
        <Sample key={start} raw={raw} value={sample || '""'} />
      ),
    );
    from = end;
  }
  return (
    <span>
      {parts}
      {text.slice(from)}
    </span>
  );
}

/** Follow reparenting and role changes without observing every change on the board. */
export function WireframeOwner({
  node,
  children,
  visited = [],
}: {
  node: Y.Map<unknown>;
  children: (section: Y.Map<unknown> | null) => ReactNode;
  visited?: Y.Map<unknown>[];
}) {
  const id = useYValue(node, () => NodeId.safeParse(node.get("parentId")).data);
  const nodes = node.parent;
  const parent: unknown = nodes instanceof Y.Map && id ? nodes.get(id) : null;
  const section = useYValue(parent instanceof Y.Map ? parent : null, () =>
    parent instanceof Y.Map && parent.get("type") === "section"
      ? parent.get("role") === "wireframe"
      : null,
  );
  if (!(parent instanceof Y.Map) || visited.includes(parent)) return children(null);
  if (section === null)
    return (
      <WireframeOwner node={parent} visited={[...visited, node]}>
        {children}
      </WireframeOwner>
    );
  return children(section ? parent : null);
}
