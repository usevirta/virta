import type { ConnectorEnd, ConnectorView } from "@virta/schema/ops";

/** An end of a connector being dragged by its handle, shown before it is written. */
export type ConnectorDraft = { id: string } & (
  | { which: "start" | "end"; end: ConnectorEnd }
  | { which: "route"; patch: Pick<ConnectorView, "labelPosition" | "elbow" | "bend"> }
);

let current: ConnectorDraft | null = null;
const listeners = new Set<() => void>();

/** The connector end drag in progress (local view state, never in the document). */
export const connectorDraft = {
  get: (): ConnectorDraft | null => current,
  set(next: ConnectorDraft | null) {
    if (next === current) return;
    current = next;
    for (const listener of [...listeners]) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
