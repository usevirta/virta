import { useState } from "react";
import { useT } from "../i18n/hooks";
import { formatShortcut } from "../shortcuts/registry";
import { Icon } from "../ui";

/** The mode switch shortcut shown in the hint (Shell registers it as `MODE_SHORTCUT`). */
const MODE_COMBO = "mod+\\";
const STORAGE_KEY = "virta.hint.dismissed";
/** Private-use placeholder that marks where the shortcut goes in the translated sentence. */
const KEY_SLOT = "";

function wasDismissed(): boolean {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function remember(): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, "1");
  } catch {
    // Storage can be unavailable; the hint then shows again next time, which is harmless.
  }
}

/**
 * The tip pill at the bottom left of the canvas (mock `.bd-hint`): how to edit a frame, open its
 * actions and switch mode. Closing it is remembered in this browser.
 */
export function CanvasHint() {
  const t = useT("common");
  const [hidden, setHidden] = useState(wasDismissed);
  if (hidden) return null;
  const [before = "", after = ""] = t("canvas.hint.text", { key: KEY_SLOT }).split(KEY_SLOT);
  return (
    <div className="bd-hint">
      <Icon name="info" size="sm" />
      <span>
        {before}
        <b>{formatShortcut(MODE_COMBO)}</b>
        {after}
      </span>
      <button
        type="button"
        className="bd-hint__x"
        aria-label={t("canvas.hint.dismiss")}
        onClick={() => {
          remember();
          setHidden(true);
        }}
      >
        <Icon name="close" size="sm" />
      </button>
    </div>
  );
}
