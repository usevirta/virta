import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n/hooks";
import { HELP_PANEL, HELP_SHORTCUT } from "../shortcuts/HelpPanel";
import { useShortcuts } from "../shortcuts/useShortcut";
import { useSmallScreen } from "../ui";
import { BoardMenu } from "./BoardMenu";
import { ClassicLayout } from "./ClassicLayout";
import { CompactLayout } from "./CompactLayout";
import { FocusLayout } from "./FocusLayout";
import { NAV_SHORTCUT } from "./FocusPills";
import { PanelHost } from "./panels/PanelHost";
import { openPanel } from "./panels/registry";
import {
  ShellContext,
  type ShellContextValue,
  type ShellProps,
  type TabNodes,
} from "./shell-context";
import { activateShell, createShellStore } from "./shell-store";
import { useUiPrefs, type UiMode } from "./ui-prefs";
import "./panels/core-panels";
import "./shell.css";

export const MODE_SHORTCUT = "mod+\\";

type Shift = { dx: number; dy: number };
type Origin = { left: number; top: number };

function panelRoot(): HTMLDivElement {
  const node = document.createElement("div");
  node.className = "shell-panel-root";
  return node;
}

/**
 * The editor shell keeps the canvas mounted across layouts. Classic and Focus share panel
 * instances. Compact leaves the saved layout alone and only shows board navigation.
 */
export function Shell({ children, ...props }: ShellProps) {
  const t = useT("common");
  const { prefs, update } = useUiPrefs();
  const mode = prefs.mode;
  const compact = useSmallScreen();
  const layout = compact ? "compact" : mode;
  const [store] = useState(createShellStore);
  const [tabNodes] = useState<TabNodes>(() => ({
    "sidebar-tab": panelRoot(),
    "inspector-tab": panelRoot(),
  }));
  const [shiftListeners] = useState(() => new Set<(shift: Shift) => void>());
  const canvasRef = useRef<HTMLElement>(null);
  const origin = useRef<Origin | null>(null);

  useLayoutEffect(() => activateShell(store), [store]);

  // Drawers and other overlays outside the app element place themselves by mode.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset["mode"] = layout;
    return () => {
      delete root.dataset["mode"];
    };
  }, [layout]);

  // The canvas element moves when the chrome changes; report the move so the camera can
  // compensate and the content stays where it was on screen.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { left, top } = canvas.getBoundingClientRect();
    const previous = origin.current;
    origin.current = { left, top };
    if (previous && (previous.left !== left || previous.top !== top)) {
      const shift = { dx: previous.left - left, dy: previous.top - top };
      for (const listener of shiftListeners) listener(shift);
    }
  }, [layout, shiftListeners]);

  useEffect(() => {
    const remember = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const { left, top } = canvas.getBoundingClientRect();
        origin.current = { left, top };
      }
    };
    window.addEventListener("resize", remember);
    return () => {
      window.removeEventListener("resize", remember);
    };
  }, []);

  const setMode = useCallback(
    (next: UiMode) => {
      if (next === mode) return;
      store.closeBoardMenu();
      update({ mode: next });
    },
    [mode, store, update],
  );

  useShortcuts([
    {
      id: "view.mode",
      combo: MODE_SHORTCUT,
      group: "view",
      labelKey: "view.mode",
      scope: "global",
      allowInInput: true,
      order: 1,
      when: () => !compact,
      run: () => {
        setMode(mode === "classic" ? "focus" : "classic");
      },
    },
    {
      id: "view.navigation",
      combo: NAV_SHORTCUT,
      group: "view",
      labelKey: "view.navigation",
      order: 2,
      when: () => !compact && mode === "focus",
      run: () => {
        store.setNavOpen(!store.getState().navOpen);
      },
    },
    {
      id: "help.shortcuts",
      combo: HELP_SHORTCUT,
      group: "help",
      labelKey: "help.shortcuts",
      when: () => !compact,
      run: () => {
        openPanel(HELP_PANEL);
      },
    },
  ]);

  const onCanvasShift = useCallback(
    (listener: (shift: Shift) => void) => {
      shiftListeners.add(listener);
      return () => {
        shiftListeners.delete(listener);
      };
    },
    [shiftListeners],
  );

  const value = useMemo<ShellContextValue>(
    () => ({ store, mode, compact, setMode, onCanvasShift, tabNodes, config: props }),
    [store, mode, compact, setMode, onCanvasShift, tabNodes, props],
  );

  const Layout = mode === "classic" ? ClassicLayout : FocusLayout;
  return (
    <ShellContext value={value}>
      <div className="v-app" data-mode={layout} role="region" aria-label={props["aria-label"]}>
        {compact ? <CompactLayout /> : <Layout key={`${mode}-start`} region="start" />}
        <main ref={canvasRef} className="v-canvas-wrap" aria-label={t("shell.canvas")}>
          {children}
        </main>
        {!compact && <Layout key={`${mode}-end`} region="end" />}
        {!compact && <PanelHost />}
        {!compact && <BoardMenu />}
      </div>
    </ShellContext>
  );
}
