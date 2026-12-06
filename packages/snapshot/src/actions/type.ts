import {
  assertEditable,
  deleteAll,
  fireChange,
  focusElement,
  isContentEditable,
  isTextField,
  keyStroke,
} from "../events";
import type { ActionOptions } from "../events";

/**
 * Types text character by character: keydown, keypress, beforeinput, input, keyup each, inserted
 * at the caret (replacing the selection). When the action has to focus the field, the caret goes
 * to its end, as after clicking past the text; a field that already has focus keeps its
 * selection. `replace` first deletes the content (the page may veto it, then the text is
 * appended). A text field whose value changed gets a final `change`, since a synthetic blur would
 * not fire one. Disabled and read-only fields are refused.
 */
export function type(element: Element, { text, replace = false }: ActionOptions<"type">): void {
  assertEditable(element, "type");
  const focused = element.ownerDocument.activeElement === element;
  focusElement(element);
  const before = isTextField(element) ? element.value : null;
  if (replace) deleteAll(element);
  if (!focused || replace) caretToEnd(element);
  for (const character of text) keyStroke(element, character === "\n" ? "Enter" : character);
  if (isTextField(element) && element.value !== before) fireChange(element);
}

function caretToEnd(element: Element): void {
  if (isTextField(element)) {
    const end = element.value.length;
    if (element.selectionStart !== null) element.setSelectionRange(end, end);
  } else if (isContentEditable(element)) {
    const selection = element.ownerDocument.getSelection();
    selection?.selectAllChildren(element);
    selection?.collapseToEnd();
  }
}
