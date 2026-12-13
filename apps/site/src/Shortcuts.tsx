import { ALIGN_COMMANDS } from "../../web/src/canvas/align";
import { TOOLS } from "../../web/src/canvas/tools/tool-store";
import { shortcuts } from "../../web/src/i18n/locales/en/common.json";
import {
  formatShortcut,
  SHORTCUT_GROUPS,
  type ShortcutGroup,
} from "../../web/src/shortcuts/registry";

const { actions, keys } = shortcuts;
const arrows = ["arrowleft", "arrowright", "arrowup", "arrowdown"];
type Binding = [string, ...string[]];

// Shell, Viewport, SelectionLayer and EditorRoute register the remaining combos on mount.
const rows: Record<ShortcutGroup, Binding[]> = {
  tools: [
    ...TOOLS.flatMap((tool): Binding[] =>
      tool.enabled && tool.key ? [[actions.tool[tool.id], tool.key]] : [],
    ),
    [actions.tool.exit, "escape"],
  ],
  view: [
    [actions.view.mode, "mod+\\"],
    [actions.view.navigation, "alt+l"],
    [actions.view.zoomFit, "shift+1"],
    [actions.view.zoomSelection, "shift+2"],
    [actions.view.zoom100, "shift+0"],
    [actions.view.zoomIn, "mod+="],
    [actions.view.zoomOut, "mod+-"],
    [actions.view.gridOverlay, "shift+g"],
  ],
  edit: [
    [actions.edit.undo, "mod+z"],
    [actions.edit.redo, "mod+shift+z"],
    [actions.edit.selectAll, "mod+a"],
    [actions.edit.deselect, "escape"],
    [actions.edit.duplicate, "mod+d"],
    [actions.edit.delete, "delete", "backspace"],
    [actions.edit.group, "mod+g"],
    [actions.edit.ungroup, "mod+shift+g"],
    [actions.edit.interact, "enter"],
    [actions.edit.exitFrame, "escape"],
    [actions.edit.nudge, ...arrows],
    [actions.edit.nudgeBig, ...arrows.map((key) => "shift+" + key)],
    [actions.formatDocument, "shift+alt+f"],
  ],
  arrange: ALIGN_COMMANDS.map((command) => [
    command.kind === "align"
      ? actions.arrange.align[command.mode]
      : actions.arrange.distribute[command.axis],
    command.combo,
  ]),
  panels: [
    [actions.tokens.editor, "mod+shift+k"],
    [actions.exports.title, "mod+shift+e"],
    [actions.versions.save, "mod+shift+s"],
  ],
  help: [[actions.help.shortcuts, "?"]],
};

function KeyList({ combos, mac }: { combos: string[]; mac: boolean }) {
  return (
    <>
      {combos.map((combo) => (
        <kbd key={combo}>{formatShortcut(combo, mac, keys)}</kbd>
      ))}
    </>
  );
}

export function Shortcuts() {
  return (
    <>
      <p>
        Press <kbd>?</kbd> on the board to see shortcuts for the current editor. Most canvas
        shortcuts pause while you type in a field, edit code or interact with a frame. Editing
        commands depend on your role and selection.
      </p>
      <p>
        Hold Space and drag to pan. Pinch or use Command (Ctrl on Windows and Linux) with the wheel
        to zoom.
      </p>
      {SHORTCUT_GROUPS.map((group) => (
        <section key={group}>
          <h2 id={group}>{shortcuts.groups[group]}</h2>
          <table className="keys">
            <thead>
              <tr>
                <th>Action</th>
                <th>Mac</th>
                <th>Windows / Linux</th>
              </tr>
            </thead>
            <tbody>
              {rows[group].map(([label, ...combos]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>
                    <KeyList combos={combos} mac />
                  </td>
                  <td>
                    <KeyList combos={combos} mac={false} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}
