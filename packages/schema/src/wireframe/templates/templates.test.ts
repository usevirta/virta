import { expect, it } from "vitest";
import { Node } from "../../index";
import { readBoardNodes } from "../../ops/board-nodes";
import { BOARD, DESKTOP, MOBILE, emptyProject, testUndo } from "../../ops/node-test-utils";
import { createText } from "../../ops/whiteboard-ops";
import {
  readWireframe,
  sectionScreens,
  wireframeLink,
  wireframeSection,
} from "../../ydoc/wireframe-ops";
import { insertWireframeTemplate, wireframeTemplates, type TemplateId } from "./index";

it.each(Object.keys(wireframeTemplates) as TemplateId[])(
  "inserts %s as a valid independent board tree in one undo step",
  (template) => {
    const project = emptyProject([MOBILE, DESKTOP]);
    const existing = createText(project, BOARD, { x: 10, y: 10, w: 120, h: 60 });
    const undo = testUndo(project);
    const nodes = project.boards.at(BOARD)!.record("nodes")!;
    const id = insertWireframeTemplate(
      project,
      BOARD,
      template,
      { x: 0, y: 0 },
      (key) => "local-" + key,
    )!;
    const section = nodes.at(id)!.y;
    expect(readWireframe(section)?.target.breakpointId).toBe(MOBILE.id);
    const screens = sectionScreens(project, BOARD, id);
    const source = wireframeTemplates[template];
    expect(screens.map((s) => s.key)).toEqual(source.map((s) => "local-" + s.title));
    const board = readBoardNodes(project, BOARD);
    expect(board).toHaveLength(nodes.ids().length);
    let links = 0;
    for (const entry of board) {
      const data = Node.parse(nodes.get(entry.id));
      const node = nodes.at(entry.id)!.y;
      if (data.type === "shape") {
        expect(wireframeSection(node)).toBe(id);
        if (data.screen) expect(data.w).toBe(MOBILE.width);
        else if (data.semantic) expect(data.text).toMatch(/^local-/);
        else expect(data.layout?.kind).toBe("column");
      } else if (data.type === "connector") {
        expect(wireframeLink(node)?.trigger).toBe("click");
        links++;
      }
    }
    expect(links).toBe(
      source.flatMap((s) => s.blocks.filter((block) => block.length === 3)).length,
    );
    expect(nodes.get(existing.id)?.parentId).toBeUndefined();
    undo.undo();
    expect(nodes.ids()).toEqual([existing.id]);
    undo.destroy();
  },
);
