import { useFrameModeOf, type FrameMode } from "../../canvas/frame/frame-mode";
import { useT } from "../../i18n/hooks";
import { Segmented } from "../../ui";
import type { NodeId } from "@virta/schema";
import "./right.css";

/** Board, Interact and Edit for the selected frame, at the top of its Design tab (mock 03). */
export function FrameModeSwitch({ frameId }: { frameId: NodeId }) {
  const t = useT("common");
  const { store, mode, recorder } = useFrameModeOf(frameId);
  if (!store) return null;
  return (
    <div className="fr-modehead">
      <Segmented<FrameMode>
        block
        aria-label={t("canvas.frameMode.switch")}
        value={mode}
        disabled={recorder !== undefined}
        options={[
          { value: "board", label: t("canvas.frameMode.board"), icon: "select" },
          { value: "interact", label: t("canvas.frameMode.interact"), icon: "cursorClick" },
          { value: "edit", label: t("canvas.frameMode.edit"), icon: "design" },
        ]}
        onValueChange={(next) => {
          store.enter(frameId, next);
        }}
      />
    </div>
  );
}
