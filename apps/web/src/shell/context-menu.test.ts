import { describe, expect, it } from "vitest";
import { radialItems, type BoardMenuEntry } from "./context-menu";

const action = (label: string, extra: Partial<BoardMenuEntry> = {}): BoardMenuEntry => ({
  label,
  onSelect: () => undefined,
  ...extra,
});

describe("radialItems", () => {
  it("shows every plain action when they fit, skipping separators and headings", () => {
    const { items, overflow } = radialItems([
      { heading: "Frame" },
      action("Edit page", { radialLabel: "Edit" }),
      { separator: true },
      action("Delete", { danger: true }),
    ]);
    expect(overflow).toBe(false);
    expect(items.map((item) => item.label)).toEqual(["Edit", "Delete"]);
    expect(items[1]?.danger).toBe(true);
  });

  it("keeps seven actions and leaves the eighth slot for More when they do not fit", () => {
    const entries = Array.from({ length: 9 }, (_, index) => action(`A${index + 1}`));
    const { items, overflow } = radialItems(entries);
    expect(overflow).toBe(true);
    expect(items.map((item) => item.label)).toEqual(["A1", "A2", "A3", "A4", "A5", "A6", "A7"]);
  });

  it("keeps a custom Focus order, omits unavailable actions and always offers More", () => {
    const { items, overflow } = radialItems(
      [action("Inspect")],
      [
        { label: "Edit", disabled: true },
        { label: "Duplicate", icon: "duplicate" },
        { label: "Show prototype links", radialLabel: "Links", icon: "flow" },
      ],
    );
    expect(items.map((item) => item.label)).toEqual(["Duplicate", "Links"]);
    expect(overflow).toBe(true);
  });

  it("shows exactly eight actions without More", () => {
    const { items, overflow } = radialItems(
      Array.from({ length: 8 }, (_, index) => action(`A${index + 1}`)),
    );
    expect(overflow).toBe(false);
    expect(items).toHaveLength(8);
  });

  it("sends submenus and disabled actions behind More", () => {
    const { items, overflow } = radialItems([
      action("Copy"),
      action("Snapshot", { items: [action("Default")] }),
      action("Paste", { disabled: true }),
    ]);
    expect(overflow).toBe(true);
    expect(items.map((item) => item.label)).toEqual(["Copy"]);
  });
});
