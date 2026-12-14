import { frameDataset, readPageDatasets } from "@virta/schema/ops";
import { useState, type Ref } from "react";
import {
  readFramePage,
  readSnapshotReplay,
  sameFramePage,
  sameSnapshotReplay,
  type FrameProps,
} from "../../canvas/frame/frame-props";
import { FrameView } from "../../canvas/frame/FrameView";
import { useFrameTokenAttributes, useTokenSheet } from "../../canvas/frame/useTokenSheet";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useCommentFrame } from "../comments/CommentMode";
import { useTailwindCss } from "../tailwind/useTailwindCss";
import { ViewerComments, type ViewerDiscussion } from "./ViewerComments";
import type { FrameEnv } from "../../canvas/frame/frame-env";
import type { FrameHost, FrameHostOptions, FrameHostState } from "../../canvas/frame/FrameHost";
import type { NodeId, PageId, ProjectDocAccessor, Flow } from "@virta/schema";

export type Device = {
  id: NodeId;
  pageId: PageId;
  settings: FrameProps;
  width: number;
  height: number;
  dataset?: string;
  title: string;
};

export function Screen({
  device,
  project,
  env,
  flows,
  onEvent,
  smartRef,
  discussion,
  hints,
}: {
  device: Device;
  project: ProjectDocAccessor;
  env: FrameEnv;
  flows: Flow[];
  discussion?: ViewerDiscussion;
  hints: "pinned" | number | undefined;
  smartRef: Ref<FrameHost["collectSmart"] | null>;
  onEvent: NonNullable<FrameHostOptions["onPrototypeEvent"]>;
}) {
  const { id, pageId, settings, dataset, width, height, title } = device;
  const page = useYValue(project.pages.y, () => readFramePage(project, pageId), sameFramePage);
  const replay = useYValue(
    project.snapshots.y,
    () => readSnapshotReplay(project, settings.snapshotId, pageId),
    sameSnapshotReplay,
  );
  const values = useYValue(
    project.pages.y,
    () => frameDataset(readPageDatasets(project, pageId), dataset)?.values ?? null,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const sheet = useTokenSheet(project);
  const attributes = useFrameTokenAttributes(project, settings.modes);
  const tailwind = useTailwindCss(project);
  const [state, setState] = useState<FrameHostState>();
  const sources = new Set(flows.filter((f) => f.from.frameId === id).map((f) => f.from.vid));
  const comments = useCommentFrame(id);
  const t = useT("common");
  if (!page) return <p role="alert">{t("viewer.unavailable")}</p>;
  const deterministic = page.deterministic;
  const snapshot =
    settings.snapshotId && replay
      ? { seed: settings.snapshotId, deterministic, actions: replay.actions }
      : deterministic
        ? { seed: pageId, deterministic, actions: [] }
        : undefined;
  return (
    <>
      <FrameView
        project={project}
        env={env}
        sourceDocId={page.sourceDocId}
        meta={page.meta}
        allowFrames={page.allowFrames === true}
        dataset={values ?? null}
        snapshot={snapshot}
        tokensCss={sheet.css}
        htmlAttributes={attributes}
        tailwindCss={tailwind.css}
        width={width}
        height={height}
        title={title}
        smartRef={smartRef}
        prototype={{ frameId: id, flows }}
        onPrototypeEvent={onEvent}
        commentRef={comments.register}
        trackRects={comments.track ? "all" : hints !== undefined && sources.size > 0}
        onState={setState}
      />
      {hints !== undefined &&
        Array.from(sources, (vid) =>
          state?.rects?.[vid]?.map(
            (box, index) =>
              box.width > 0 &&
              box.height > 0 && (
                <div
                  key={hints + ":" + vid + ":" + index}
                  className="pv-hotspot"
                  data-flash={hints !== "pinned" ? "" : undefined}
                  aria-hidden="true"
                  style={{
                    left: box.x - (state.scrollX ?? 0),
                    top: box.y - (state.scrollY ?? 0),
                    width: box.width,
                    height: box.height,
                  }}
                />
              ),
          ),
        )}
      {discussion && <ViewerComments discussion={discussion} device={device} state={state} />}
      {state?.snapshot?.failure && <div role="alert">{t("viewer.snapshot")}</div>}
    </>
  );
}
