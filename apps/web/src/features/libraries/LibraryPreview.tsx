import { readComponents, type Component, type ProjectDocAccessor } from "@virta/schema";
import { useId, useState, type ComponentProps } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { createFrameSlots, useFrameSlot } from "../../panels/left/components/frame-slots";
import { thumbnail } from "../../panels/left/components/thumbnail";
import { Icon, useTheme } from "../../ui";
import { PreviewFrame } from "../components/editor/ComponentPreview";
import { createPreviewCache } from "../components/editor/preview-cache";

export function useLibraryPreviews(project: ProjectDocAccessor | null) {
  const [previews] = useState(() => ({ slots: createFrameSlots(20), cache: createPreviewCache() }));
  const components = useYValue(
    project?.library.y ?? null,
    () => readComponents(project!),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  return { previews, components: components ?? [] };
}

type Props = {
  project: ProjectDocAccessor;
  previews: ReturnType<typeof useLibraryPreviews>["previews"];
  component: Component;
  combo?: Record<string, string>;
} & Pick<ComponentProps<typeof PreviewFrame>, "definitions" | "publishedTokens">;

export function LibraryPreview({ project, previews, component, combo, ...published }: Props) {
  const t = useT("common");
  const { resolvedTheme } = useTheme();
  const { observe, on } = useFrameSlot(useId(), previews.slots, { margin: "0px" });
  const source = on
    ? thumbnail(
        combo
          ? {
              ...component,
              variants: Object.entries(combo).map(([name, value]) => ({ name, values: [value] })),
            }
          : component,
        resolvedTheme,
      )
    : null;
  return (
    <span className="cl-preview" ref={observe}>
      {source ? (
        <PreviewFrame
          project={project}
          {...source}
          {...published}
          cache={previews.cache}
          fit="fill"
          title={t("libraryPage.preview", { name: component.name })}
        />
      ) : (
        <Icon name="component" />
      )}
    </span>
  );
}
