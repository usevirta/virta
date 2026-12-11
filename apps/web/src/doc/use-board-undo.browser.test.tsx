import { NodeId, type ProjectDocAccessor } from "@virta/schema";
import { moveNode } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { dispatchShortcut, IS_MAC, registerShortcut } from "../shortcuts/registry";
import { useBoardUndo } from "./use-board-undo";

const FRAME = NodeId.parse("frame0000001");
const position = (project: ProjectDocAccessor) =>
  project.boards.at(BOARD)?.record("nodes")?.get(FRAME);
const undoKey = () =>
  new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: IS_MAC, ctrlKey: !IS_MAC });

function Probe(props: { project: ProjectDocAccessor; readOnly: boolean; paused: () => boolean }) {
  useBoardUndo(props.project, props.readOnly, props.paused);
  return null;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("useBoardUndo", () => {
  it("leaves Cmd/Ctrl+Z to a frame in edit mode, even when registered after it", async () => {
    const project = projectWith([frame("frame0000001", { x: 10, y: 20 })]);
    const pageUndo = vi.fn();
    cleanups.push(
      registerShortcut({
        id: "edit.undo",
        combo: "mod+z",
        group: "edit",
        labelKey: "edit.undo",
        run: pageUndo,
      }),
    );
    let editing = true;
    const paused = () => editing;
    // Read-only first, then writable: the board bindings register after the page's.
    const screen = await render(<Probe project={project} readOnly paused={paused} />);
    cleanups.push(() => void screen.unmount());
    await screen.rerender(<Probe project={project} readOnly={false} paused={paused} />);
    moveNode(project, BOARD, FRAME, { x: 300, y: 400 });

    expect(dispatchShortcut(undoKey())).toBe(true);
    expect(pageUndo).toHaveBeenCalledTimes(1);
    expect(position(project)).toMatchObject({ x: 300, y: 400 });

    editing = false;
    expect(dispatchShortcut(undoKey())).toBe(true);
    expect(pageUndo).toHaveBeenCalledTimes(1);
    expect(position(project)).toMatchObject({ x: 10, y: 20 });
  });
});
