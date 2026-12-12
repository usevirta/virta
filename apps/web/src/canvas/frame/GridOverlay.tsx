import { useMemo } from "react";
import { gridColumns, resolveGridGeometry } from "./grid-overlay";
import { useTokenPreview, useTokenSheet } from "./useTokenSheet";
import type { ProjectDocAccessor, StyleId } from "@virta/schema";
import type { ModeSelection } from "@virta/tokens";

type Props = {
  project: ProjectDocAccessor;
  /** The grid style the frame shows (`FrameNode.gridOverlay`). */
  styleId: StyleId;
  /** Token modes the frame forces; the others follow the board preview. */
  modes: ModeSelection | undefined;
  /** Size of the frame document, in board units. */
  width: number;
  height: number;
};

/**
 * The layout grid of a frame (08 · Grid style): the columns of its grid style drawn over the
 * page, on the board and outside the iframe, so the page never sees it. Bound gutter and margin
 * resolve in the frame's modes over the board preview, as the page's own tokens do. Nothing is
 * drawn while the style is missing or does not resolve.
 */
export function GridOverlay({ project, styleId, modes, width, height }: Props) {
  const { tokens } = useTokenSheet(project);
  const [preview] = useTokenPreview(project);
  const key = JSON.stringify(modes ?? {});
  const columns = useMemo(() => {
    const geometry = resolveGridGeometry(tokens, styleId, {
      ...preview,
      ...(JSON.parse(key) as ModeSelection),
    });
    return geometry === null ? [] : gridColumns(width, geometry);
  }, [tokens, styleId, preview, key, width]);
  if (columns.length === 0) return null;
  return (
    <div className="fr-grid" data-testid="grid-overlay" aria-hidden="true" style={{ height }}>
      {columns.map((column, index) => (
        <div key={index} className="fr-grid__col" style={{ left: column.x, width: column.width }} />
      ))}
    </div>
  );
}
