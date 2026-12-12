import type { Flow, NodeId } from "@virta/schema";

export type Layer = {
  key: number;
  id: NodeId;
  position?: Flow["overlayPosition"];
  dismiss?: boolean;
};
export type Navigation = {
  start: NodeId;
  serial: number;
  layers: Layer[];
  history: Layer[][];
  held?: { flowId: string; previous: Layer[] };
};
export type Action =
  Flow | "back" | "close-overlay" | "restart" | { start: NodeId } | { end: string };

export function begin(start: NodeId, serial = 0): Navigation {
  return { start, serial, layers: [{ key: serial, id: start }], history: [] };
}

export function navigate(state: Navigation, action: Action): Navigation {
  const { layers, history, held } = state;
  const serial = state.serial + 1;
  if (action === "restart") return begin(state.start, serial);
  if (typeof action === "object" && "start" in action) return begin(action.start, serial);
  if (typeof action === "object" && "end" in action)
    return held?.flowId === action.end
      ? { ...state, held: undefined, layers: held.previous }
      : state;
  if (typeof action === "string") {
    if (held) return navigate(state, { end: held.flowId });
    if (layers.length > 1) return { ...state, layers: layers.slice(0, -1) };
    const last = history.at(-1);
    return action === "back" && last
      ? { ...state, layers: last, history: history.slice(0, -1) }
      : state;
  }
  if ("action" in action.to)
    return action.to.action === "url" ? state : navigate(state, action.to.action);
  const overlay = action.presentation !== "navigate";
  const layer: Layer = { key: serial, id: action.to.frameId };
  if (overlay) {
    layer.position = action.overlayPosition ?? "center";
    layer.dismiss = action.closeOnOutsideClick ?? true;
  }
  const swap = action.presentation === "swap" && layers.length > 1;
  const temporary = action.trigger === "hover" || action.trigger === "press";
  if (overlay && !swap && layers.length >= 16) return state;
  return {
    ...state,
    serial,
    layers: overlay ? [...(swap ? layers.slice(0, -1) : layers), layer] : [layer],
    held: temporary ? { flowId: action.id, previous: layers } : undefined,
    history: overlay || temporary ? history : [...history.slice(-99), layers],
  };
}

export function externalUrl(value?: string) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) ? url.href : null;
}
