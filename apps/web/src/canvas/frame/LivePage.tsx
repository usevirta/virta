import { AUTO_FRAME_HEIGHT, type DatasetValues } from "@virta/schema/ops";
import { useRef, useState, useLayoutEffect } from "react";
import { useYValue } from "../../collab/useYValue";
import { useTailwindCss } from "../../features/tailwind/useTailwindCss";
import { useT } from "../../i18n/hooks";
import { Skeleton, Text } from "../../ui";
import { useFrameEnv } from "./frame-env";
import { readFramePage, sameFramePage } from "./frame-props";
import { FrameView } from "./FrameView";
import { useFrameTokenAttributes, useTokenSheet } from "./useTokenSheet";
import type { FrameNode, PageId, ProjectDocAccessor } from "@virta/schema";
import "./LivePage.css";

export function LivePage({
  project,
  pageId,
  width,
  height,
  title,
  frame,
  values,
}: {
  project: ProjectDocAccessor;
  pageId: PageId;
  width: number;
  height: number | undefined;
  title: string;
  frame?: FrameNode | undefined;
  values: DatasetValues | null;
}) {
  const t = useT();
  const env = useFrameEnv(true);
  const page = useYValue(project.pages.y, () => readFramePage(project, pageId), sameFramePage);
  const sheet = useTokenSheet(project);
  const attributes = useFrameTokenAttributes(project, frame?.modes);
  const tailwind = useTailwindCss(project);
  const container = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [measured, setMeasured] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setScale(entry.contentRect.width / width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);
  const h = height ?? measured ?? frame?.h ?? AUTO_FRAME_HEIGHT;
  return (
    <div ref={container} className="live-page" style={{ height: h * scale, maxWidth: width }}>
      {!page || env === "failed" ? (
        <Text>{t("viewer.unavailable")}</Text>
      ) : !env ? (
        <Skeleton label={title} />
      ) : (
        <div
          style={{ width, height: h, transform: `scale(${scale})`, transformOrigin: "top left" }}
        >
          <FrameView
            project={project}
            env={env}
            sourceDocId={page.sourceDocId}
            meta={page.meta}
            allowFrames={page.allowFrames === true}
            dataset={values}
            tokensCss={sheet.css}
            htmlAttributes={attributes}
            tailwindCss={tailwind.css}
            snapshot={
              page.deterministic ? { seed: pageId, deterministic: true, actions: [] } : undefined
            }
            width={width}
            height={h}
            title={title}
            onState={(state) => setMeasured(state.height)}
          />
        </div>
      )}
    </div>
  );
}
