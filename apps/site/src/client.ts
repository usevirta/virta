import "../../web/src/ui/tokens.css";
import "../../web/src/ui/components/Logo.css";
import "./site.css";
import "./demo.css";
import "./features.css";
import "./workflows.css";
import "./docs.css";

const scheme = matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
const toggle = document.querySelector<HTMLButtonElement>(".theme");
function setTheme(dark: boolean) {
  root.dataset.theme = dark ? "dark" : "light";
  toggle?.setAttribute("aria-label", dark ? "Use light theme" : "Use dark theme");
}
setTheme(root.dataset.theme === "dark");
const followSystem = () => setTheme(scheme.matches);
try {
  if (!localStorage.getItem("virta.site.theme")) scheme.addEventListener("change", followSystem);
} catch {
  scheme.addEventListener("change", followSystem);
}
toggle?.addEventListener("click", () => {
  scheme.removeEventListener("change", followSystem);
  setTheme(root.dataset.theme !== "dark");
  try {
    localStorage.setItem("virta.site.theme", root.dataset.theme ?? "");
  } catch {
    /* Storage is optional. */
  }
});

function activateDemo(board: HTMLElement) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const play = board.querySelector("button.playback");
  const zoom = board.querySelector("button.zoom");
  let visible = false;
  let paused = false;
  let wide = false;
  function update() {
    board.toggleAttribute(
      "data-running",
      visible && !document.hidden && !motion.matches && !paused && !wide,
    );
    board.toggleAttribute("data-paused", paused || wide);
    board.toggleAttribute("data-wide", wide);
    play?.setAttribute("aria-label", paused || wide ? "Play animation" : "Pause animation");
    zoom?.setAttribute("aria-label", wide ? "Zoom in to frame" : "Zoom out to board");
    const label = zoom?.querySelector("span");
    if (label) label.textContent = wide ? "Frame" : "Board";
  }
  play?.addEventListener("click", () => {
    paused = !(paused || wide);
    wide = false;
    update();
  });
  zoom?.addEventListener("click", () => {
    wide = !wide;
    update();
  });
  motion.addEventListener("change", update);
  document.addEventListener("visibilitychange", update);
  new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting;
    update();
  }).observe(board);
}

function activateScroll(stage: HTMLElement, board: HTMLElement) {
  const cue = stage.querySelector<HTMLElement>(".scroll-cue");
  const controls = board.querySelector<HTMLElement>(".demo-controls");
  if (!cue || !controls) return;
  let observer: IntersectionObserver | undefined;
  let frame = 0;
  let pin = 0;
  let travel = 0;
  let effects: Animation[] = [];
  // Only the fallback scrubs the paused, one-second copy of the CSS sequence.
  function scrub() {
    frame = 0;
    const elapsed = (pin - stage.getBoundingClientRect().top) / travel;
    for (const effect of effects) effect.currentTime = Math.max(0, Math.min(1, elapsed)) * 1000;
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(scrub);
  }
  function track(visible: boolean) {
    if (visible && travel) {
      window.addEventListener("scroll", schedule, { passive: true });
      schedule();
    } else {
      window.removeEventListener("scroll", schedule);
      cancelAnimationFrame(frame);
      frame = 0;
      if (travel) scrub();
    }
  }
  const measure = () => {
    observer?.disconnect();
    travel = stage.offsetHeight - board.offsetHeight;
    if (!travel) {
      controls.inert = false;
      track(false);
      return;
    }
    const style = getComputedStyle(board);
    pin = parseFloat(style.top);
    const native = !!style.getPropertyValue("--story-timeline");
    if (!native) {
      effects = board
        .getAnimations({ subtree: true })
        .filter((effect) => effect.effect?.getTiming().duration === 1000);
    }
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === cue) controls.inert = entry.boundingClientRect.bottom <= pin;
          else track(entry.isIntersecting);
        }
      },
      { rootMargin: `-${pin}px 0px 0px` },
    );
    observer.observe(cue);
    if (!native) observer.observe(stage);
  };
  new ResizeObserver(measure).observe(stage);
  window.addEventListener("resize", measure);
}

const demo = document.querySelector<HTMLElement>("[data-demo]");
if (demo?.parentElement) {
  activateDemo(demo);
  activateScroll(demo.parentElement, demo);
}

const reveal = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add("shown");
        reveal.unobserve(entry.target);
      }
    }
  },
  { threshold: 0.15 },
);
document.querySelectorAll("[data-reveal]").forEach((el) => reveal.observe(el));

for (const button of document.querySelectorAll<HTMLButtonElement>("button[aria-controls]")) {
  const menu = document.getElementById(button.getAttribute("aria-controls") ?? "");
  if (!menu) continue;
  const expand = (open: boolean) => {
    button.setAttribute("aria-expanded", String(open));
    menu.toggleAttribute("data-open", open);
  };
  button.addEventListener("click", () => expand(!menu.hasAttribute("data-open")));
  document.addEventListener("click", (e) => {
    if (!button.contains(e.target as Node)) expand(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.hasAttribute("data-open")) {
      expand(false);
      button.focus();
    }
  });
  document.addEventListener("focusin", (e) => {
    if (e.target !== button && !menu.contains(e.target as Node)) expand(false);
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>(".copy")) {
  button.addEventListener("click", () => {
    const code = button.parentElement?.querySelector("code");
    if (!code) return;
    const show = (message: string) => {
      button.textContent = message;
      setTimeout(() => {
        button.textContent = "Copy";
      }, 2300);
    };
    void (async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        show("Copied");
      } catch {
        const selection = window.getSelection();
        selection?.selectAllChildren(code);
        show("Copy manually");
      }
    })();
  });
}

for (const item of document.querySelectorAll<HTMLDetailsElement>(".workflow-list details")) {
  item.querySelector("summary")?.addEventListener("click", (event) => {
    if (item.open) {
      event.preventDefault();
      return;
    }
    // Closing a taller example above this one can move its summary off screen.
    requestAnimationFrame(() => {
      if (item.open && item.getBoundingClientRect().top < 0) {
        item.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
  });
}

const viewer = document.querySelector(".prototype .viewer");
const frame = viewer?.querySelector<HTMLElement>(".present-frame");
if (viewer && frame) {
  const starts = viewer.querySelectorAll<HTMLButtonElement>(".line button");
  const screens = frame.querySelectorAll<HTMLElement>("[data-screen]");
  const present = (button: HTMLButtonElement) => {
    const { page, transition } = button.dataset;
    if (!transition) {
      for (const start of starts) start.setAttribute("aria-pressed", String(start === button));
    }
    // The discovery start plays the opening Home → Destinations transition.
    if (transition) frame.dataset.motion = transition;
    else delete frame.dataset.motion;
    for (const screen of screens) {
      screen.hidden = screen.dataset.screen !== page;
      if (!screen.hidden && frame.contains(button)) {
        screen.querySelector("button")?.focus({ preventScroll: true });
      }
    }
  };
  for (const button of viewer.querySelectorAll<HTMLButtonElement>("button[data-page]")) {
    button.addEventListener("click", () => present(button));
  }
  document.querySelector("#flow-canvas")?.addEventListener("change", () => present(starts[0]!));
}

for (const compare of document.querySelectorAll(".compare")) {
  const options = compare.querySelectorAll("button");
  for (const button of options) {
    button.addEventListener("click", () => {
      const reset = button.getAttribute("aria-pressed") === "true";
      for (const option of options) {
        const chosen = !reset && option === button;
        option.setAttribute("aria-pressed", String(chosen));
        const label = option.querySelector("span");
        const text = chosen ? "Adopted" : "Adopt";
        if (label) label.textContent = text;
        const name = option.getAttribute("aria-label");
        if (name) option.setAttribute("aria-label", name.replace(/^Adopt(ed)?/, text));
      }
    });
  }
}
