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
import { useTailwindCss } from "../tailwind/useTailwindCss";
import type { FrameEnv } from "../../canvas/frame/frame-env";
import type { FrameHost, FrameHostOptions } from "../../canvas/frame/FrameHost";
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
}: {
  device: Device;
  project: ProjectDocAccessor;
  env: FrameEnv;
  flows: Flow[];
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
  const [failed, setFailed] = useState(false);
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
        onState={(state) => setFailed(!!state.snapshot?.failure)}
      />
      {failed && <div role="alert">{t("viewer.snapshot")}</div>}
    </>
  );
}
