import { useLayoutEffect, useRef } from "react";
import { cx } from "../../ui";
import { useShell } from "../shell-context";

/**
 * Where a host shows the selected tab of a placement. The tab content lives in a stable element
 * (rendered by PanelHost); the outlet only moves that element into place, so a mode switch keeps
 * the panel instance and its local state.
 */
export function PanelOutlet({
  placement,
  className,
}: {
  placement: "sidebar-tab" | "inspector-tab";
  className?: string;
}) {
  const { tabNodes } = useShell();
  const node = tabNodes[placement];
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    host.appendChild(node);
    return () => {
      if (node.parentNode === host) host.removeChild(node);
    };
  }, [node]);
  return <div ref={ref} className={cx("shell-outlet", className)} />;
}
