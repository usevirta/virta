import { navigate, type Action, type Navigation } from "./navigator";
import { smartOverlay, type Collect } from "./smart-animate";
import type { Flow } from "@virta/schema";

const translate = (x: number, y = 0) => ({ transform: `translate(${x}%, ${y}%)` });
export function keyframes(animation: Flow["animation"]): {
  incoming: Keyframe[];
  outgoing: Keyframe[];
} {
  switch (animation) {
    case "instant":
      return { incoming: [], outgoing: [] };
    case "dissolve":
    case "smart":
      return {
        incoming: [{ opacity: 0 }, { opacity: 1 }],
        outgoing: [{ opacity: 1 }, { opacity: 0 }],
      };
    case "push":
      return {
        incoming: [translate(100), translate(0)],
        outgoing: [translate(0), translate(-100)],
      };
    default:
      return {
        incoming: [
          animation === "slide-up"
            ? translate(0, 100)
            : translate(animation === "slide-left" ? 100 : -100),
          translate(0),
        ],
        outgoing: [],
      };
  }
}

export type Playback = {
  state: Navigation;
  transition?: { from: Navigation; flow: Flow; ready: boolean };
  queued?: Flow;
};
type Event = Action | { ready: number } | { done: number };
export function playback(player: Playback, event: Event): Playback {
  const { state, transition } = player;
  if (typeof event === "object") {
    if ("ready" in event)
      return transition && !transition.ready && event.ready === state.serial
        ? { ...player, transition: { ...transition, ready: true } }
        : player;
    if ("done" in event)
      return transition && event.done === state.serial
        ? player.queued
          ? playback({ state }, player.queued)
          : { state }
        : player;
    if ("trigger" in event && transition)
      return event.trigger === "after-delay" ? { ...player, queued: event } : player;
  }
  const next = navigate(state, event);
  if (next === state) return player;
  if (typeof event === "object" && "to" in event && "frameId" in event.to)
    return { state: next, transition: { from: state, flow: event, ready: false } };
  return { state: next };
}

export async function playTransition(
  incoming: HTMLElement,
  outgoing: HTMLElement | null,
  flow: Flow,
  reduced: boolean,
  signal: AbortSignal,
  collectors: Map<number, Collect>,
) {
  if (reduced || !flow.durationMs || flow.animation === "instant") return;
  const duration = Math.min(60000, flow.durationMs);
  const options: KeyframeAnimationOptions = {
    duration,
    easing: flow.easing,
    fill: "both",
  };
  const frames = keyframes(flow.animation);
  const animations: Animation[] = [];
  const cancel = () => animations.forEach((animation) => animation.cancel());
  signal.addEventListener("abort", cancel, { once: true });
  let overlay: HTMLIFrameElement | null = null;
  try {
    if (flow.animation === "smart" && outgoing) {
      incoming.style.opacity = "0";
      overlay = await smartOverlay(incoming, outgoing, collectors, duration, flow.easing, signal);
      if (signal.aborted) return;
    }
    animations.push(incoming.animate(frames.incoming, options));
    if (outgoing && frames.outgoing.length)
      animations.push(outgoing.animate(frames.outgoing, options));
    await Promise.allSettled(animations.map((a) => a.finished));
  } catch {
    // An invalid peer-supplied easing degrades to instant navigation.
  } finally {
    overlay?.remove();
    incoming.style.opacity = "";
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}
