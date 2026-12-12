import { afterEach, describe, expect, it } from "vitest";
import { installFileDropGuard } from "./file-drop-guard";

let uninstall: (() => void) | null = null;
afterEach(() => {
  uninstall?.();
  uninstall = null;
  document.body.replaceChildren();
});

function drag(type: "dragover" | "drop", target: Element, withFile: boolean) {
  const data = new DataTransfer();
  if (withFile) data.items.add(new File(["x"], "photo.png", { type: "image/png" }));
  else data.setData("text/plain", "hello");
  const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data });
  target.dispatchEvent(event);
  return event;
}

describe("file drop guard", () => {
  it("refuses files dropped where no drop zone takes them", () => {
    uninstall = installFileDropGuard(window);
    const canvas = document.body.appendChild(document.createElement("div"));
    expect(drag("dragover", canvas, true).defaultPrevented).toBe(true);
    expect(drag("drop", canvas, true).defaultPrevented).toBe(true);
  });

  it("leaves drags without files alone", () => {
    uninstall = installFileDropGuard(window);
    const other = document.body.appendChild(document.createElement("div"));
    expect(drag("dragover", other, false).defaultPrevented).toBe(false);
    expect(drag("drop", other, false).defaultPrevented).toBe(false);

    uninstall();
    uninstall = null;
    expect(drag("drop", other, true).defaultPrevented).toBe(false);
  });
});
