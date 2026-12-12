import { NodeId, Vid, type BoardId, type ProjectDocAccessor } from "@virta/schema";
import { createFlow } from "@virta/schema/ops";
import { useContext, useRef, useState, type PointerEvent } from "react";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Select } from "../../ui";
import { clientToScreen, screenToBoard, type Camera } from "../coords";
import { selectedRect } from "../frame/ElementOutline";
import { FrameModeContext, useFrameModeState } from "../frame/frame-mode";
import { hitTest } from "../selection/hit-test";
import { elementRectOnBoard, rectToScreen, type FrameBox } from "./arrow-geometry";
import { frameTitle } from "./flow-labels";
import type { PrototypeStore } from "./prototype-store";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frames: ReadonlyMap<string, FrameBox>;
  camera: Camera;
  store: PrototypeStore;
  select: (id: string) => void;
};
export function ConnectHandle({ project, boardId, frames, camera, store, select }: Props) {
  const { frameId, mode, element } = useFrameModeState(useContext(FrameModeContext));
  const [target, setTarget] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const start = useRef({ x: 0, y: 0 });
  const dragged = useRef(false);
  const t = useT("common");
  const source = frameId && frames.get(frameId);
  const vid = Vid.safeParse(element?.vid);
  if (!source || !frameId || mode !== "edit" || !element || !vid.success) return null;
  const rect = selectedRect(element, store.rectsOf(frameId) ?? null);
  if (!rect) return null;
  const hot = rectToScreen(elementRectOnBoard(source, rect), camera);
  const position = { left: hot.x + hot.w, top: hot.y + hot.h / 2 };
  const targets = Array.from(frames, ([id, box]) => ({ id, ...box })).filter(
    (f) => f.id !== frameId,
  );
  function at(event: PointerEvent<HTMLButtonElement>) {
    const layer = event.currentTarget.parentElement;
    if (!layer) return null;
    return hitTest(
      targets,
      screenToBoard(
        clientToScreen({ x: event.clientX, y: event.clientY }, layer.getBoundingClientRect()),
        camera,
      ),
    );
  }
  function trackDrag(event: PointerEvent<HTMLButtonElement>) {
    if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) >= 4)
      dragged.current = true;
    return dragged.current;
  }
  function connect(id: string | null) {
    const dest = NodeId.safeParse(id);
    if (!dest.success || !frameId || !vid.success || !targets.some((f) => f.id === id)) return;
    setChoosing(false);
    const created = createFlow(project, boardId, {
      from: { frameId, vid: vid.data },
      to: { frameId: dest.data },
    });
    if (created) select(created);
  }
  const highlighted = target ? frames.get(target) : null;
  const box = highlighted && rectToScreen(highlighted, camera);
  return (
    <>
      {box && highlighted && (
        <div
          className="pf-target"
          style={{
            left: box.x,
            top: box.y,
            width: box.w,
            height: box.h,
            transform: `rotate(${highlighted.rotation}deg)`,
          }}
        />
      )}
      <Button
        className="pf-connect"
        icon
        variant="flow"
        aria-label={t("prototype.flow.connect")}
        style={position}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          start.current = { x: e.clientX, y: e.clientY };
          dragged.current = false;
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId) && trackDrag(e)) setTarget(at(e));
        }}
        onPointerUp={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          if (trackDrag(e)) connect(at(e));
          setTarget(null);
        }}
        onLostPointerCapture={() => setTarget(null)}
        onClick={(e) => {
          if (e.detail === 0 || !dragged.current) setChoosing((open) => !open);
        }}
      >
        <Icon name="plus" size="sm" />
      </Button>
      {choosing && (
        <Select
          className="pf-dest"
          style={position}
          aria-label={t("prototype.flow.destination")}
          value=""
          onChange={(e) => connect(e.target.value)}
        >
          <option value="">{t("prototype.flow.destination")}</option>
          {targets.map((f) => (
            <option key={f.id} value={f.id}>
              {frameTitle(project, boardId, f.id) || t("prototype.untitledFrame")}
            </option>
          ))}
        </Select>
      )}
    </>
  );
}
