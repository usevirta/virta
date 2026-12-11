import { spacingBands, type Band, type Box } from "./spacing-bands";
import "./frame-mode.css";

type Props = {
  /** Border box of the selected element, in frame document pixels. */
  rect: Box;
  /** Its computed styles (padding, margin, border widths). */
  styles: Readonly<Record<string, string>>;
};

const band = (kind: "padding" | "margin", { side, ...box }: Band) => (
  <div
    key={`${kind}-${side}`}
    className={`fm-space fm-space--${kind}`}
    data-testid={`spacing-${kind}-${side}`}
    style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
  />
);

/**
 * The padding and margin of the element selected in edit mode, tinted around and inside its
 * outline, from what the frame's runtime reports.
 */
export function SpacingOverlay({ rect, styles }: Props) {
  const { padding, margin } = spacingBands(rect, styles);
  return (
    <>
      {margin.map((each) => band("margin", each))}
      {padding.map((each) => band("padding", each))}
    </>
  );
}
