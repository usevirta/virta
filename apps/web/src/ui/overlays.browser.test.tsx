import { describe, expect, it, vi } from "vitest";
import { userEvent, page } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  Button,
  ContextMenu,
  Drawer,
  Menu,
  Modal,
  PageView,
  Popover,
  RadialMenu,
  Tooltip,
  ToastProvider,
  useToast,
  type MenuEntry,
} from "./index";

function items(onSelect: (name: string) => void): MenuEntry[] {
  return [
    {
      label: "Edit",
      onSelect: () => {
        onSelect("edit");
      },
    },
    {
      label: "Duplicate",
      onSelect: () => {
        onSelect("duplicate");
      },
    },
    {
      label: "Snapshot",
      items: [
        {
          label: "Record",
          onSelect: () => {
            onSelect("record");
          },
        },
        { label: "Static state" },
      ],
    },
    { separator: true },
    {
      label: "Delete",
      danger: true,
      onSelect: () => {
        onSelect("delete");
      },
    },
  ];
}

const focusedText = () => {
  const active = document.activeElement;
  return active?.getAttribute("role") === "menuitem" ? (active.textContent ?? "") : "";
};
const focusMoved = (text: string) => expect.poll(focusedText).toContain(text);

describe("Menu", () => {
  it("opens from the keyboard and navigates with arrows, Enter and Escape", async () => {
    const onSelect = vi.fn();
    await render(<Menu items={items(onSelect)} trigger={<Button>Actions</Button>} />);

    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("menu")).toBeVisible();

    await userEvent.keyboard("{ArrowDown}");
    expect(focusedText()).toContain("Duplicate");
    await userEvent.keyboard("{ArrowUp}");
    expect(focusedText()).toContain("Edit");

    await userEvent.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("edit");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  });

  it("opens a submenu with the right arrow and closes it with the left arrow", async () => {
    const onSelect = vi.fn();
    await render(<Menu items={items(onSelect)} trigger={<Button>Actions</Button>} />);
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{ArrowDown}");
    await focusMoved("Snapshot");

    await userEvent.keyboard("{ArrowRight}");
    await expect.element(page.getByRole("menuitem", { name: "Record" })).toBeVisible();
    expect(focusedText()).toContain("Record");

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(page.getByRole("menuitem", { name: "Record" })).not.toBeInTheDocument();
    expect(focusedText()).toContain("Snapshot");

    await userEvent.keyboard("{ArrowRight}{Enter}");
    expect(onSelect).toHaveBeenCalledWith("record");
  });
});

describe("ContextMenu", () => {
  it("opens at the pointer and supports the same keyboard navigation", async () => {
    const onSelect = vi.fn();
    await render(
      <ContextMenu items={items(onSelect)}>
        <div data-testid="area" style={{ width: 200, height: 100 }}>
          Area
        </div>
      </ContextMenu>,
    );
    const area = page.getByTestId("area").element();
    area.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 60,
        clientY: 40,
      }),
    );
    await expect.element(page.getByRole("menu")).toBeVisible();

    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{ArrowDown}");
    await focusMoved("Duplicate");
    await userEvent.keyboard("{ArrowDown}");
    await focusMoved("Snapshot");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(page.getByRole("menuitem", { name: "Static state" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByRole("menuitem", { name: "Static state" }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  });
});

describe("Modal", () => {
  it("traps focus and returns it to the opener", async () => {
    await render(
      <Modal title="Rename" trigger={<Button>Open</Button>} footer={<Button>Save</Button>}>
        <input aria-label="Name" />
      </Modal>,
    );
    const opener = page.getByRole("button", { name: "Open" });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "Rename" });
    await expect.element(dialog).toBeVisible();

    const dialogElement = dialog.element();
    for (let step = 0; step < 6; step += 1) {
      await userEvent.tab();
      expect(dialogElement.contains(document.activeElement), `tab ${step}`).toBe(true);
    }

    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(opener.element());
  });
});

describe("Drawer", () => {
  it("closes with Escape and returns focus to the opener", async () => {
    await render(
      <Drawer title="Inspector" trigger={<Button>Open</Button>}>
        <input aria-label="Name" />
      </Drawer>,
    );
    const opener = page.getByRole("button", { name: "Open" });
    await opener.click();
    const drawer = page.getByRole("dialog", { name: "Inspector" });
    await expect.element(drawer).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(opener.element());
  });

  it("closes with Escape from an input inside the drawer", async () => {
    await render(
      <Drawer title="Inspector" defaultOpen>
        <input aria-label="Name" />
      </Drawer>,
    );
    const input = page.getByRole("textbox", { name: "Name" });
    await expect.element(input).toBeVisible();
    (input.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog", { name: "Inspector" })).not.toBeInTheDocument();
  });
});

describe("PageView", () => {
  it("closes with Escape and returns focus to the opener", async () => {
    await render(
      <PageView title="History" backLabel="Back to board" trigger={<Button>Open</Button>}>
        <p>Content</p>
      </PageView>,
    );
    const opener = page.getByRole("button", { name: "Open" });
    await opener.click();
    const view = page.getByRole("dialog", { name: "History" });
    await expect.element(view).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(view).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(opener.element());
  });

  it("closes from the back button and returns focus to the opener", async () => {
    await render(
      <PageView title="History" backLabel="Back to board" trigger={<Button>Open</Button>}>
        <p>Content</p>
      </PageView>,
    );
    const opener = page.getByRole("button", { name: "Open" });
    await opener.click();
    await page.getByRole("button", { name: "Back to board" }).click();
    await expect.element(page.getByRole("dialog", { name: "History" })).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(opener.element());
  });
});

describe("Escape stack", () => {
  it("closes the popover over a modal first, then the modal, also from an input", async () => {
    await render(
      <Modal title="Settings" defaultOpen>
        <Popover title="Colors" trigger={<Button>Pick</Button>}>
          <input aria-label="Hex value" />
        </Popover>
      </Modal>,
    );
    await page.getByRole("button", { name: "Pick" }).click();
    const input = page.getByRole("textbox", { name: "Hex value" });
    await expect.element(input).toBeVisible();
    (input.element() as HTMLInputElement).focus();
    expect(document.activeElement).toBe(input.element());

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog", { name: "Colors" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("dialog", { name: "Settings" })).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
  });

  it("lets Escape reach the dialog while toasts are visible", async () => {
    function Notify() {
      const toast = useToast();
      return (
        <Button
          onClick={() => {
            toast({ message: "Saved" });
            toast({ message: "Synced" });
          }}
        >
          Notify
        </Button>
      );
    }
    await render(
      <ToastProvider>
        <Modal title="Members" defaultOpen>
          <Notify />
        </Modal>
      </ToastProvider>,
    );
    await page.getByRole("button", { name: "Notify" }).click();
    await expect.element(page.getByText("Saved")).toBeVisible();
    await expect.element(page.getByText("Synced")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog", { name: "Members" })).not.toBeInTheDocument();
  });

  it("includes the radial menu in the same stack", async () => {
    const onOpenChange = vi.fn();
    await render(
      <Modal title="Board" defaultOpen>
        <RadialMenu
          open
          onOpenChange={onOpenChange}
          x={300}
          y={300}
          aria-label="Actions"
          items={[{ label: "Edit" }, { label: "Delete", danger: true }]}
        />
      </Modal>,
    );
    await expect.element(page.getByRole("menu", { name: "Actions" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await expect.element(page.getByRole("dialog", { name: "Board" })).toBeVisible();
  });
});

describe("RadialMenu", () => {
  it("moves with arrows and selects with Enter", async () => {
    const onSelect = vi.fn();
    const onOpenChange = vi.fn();
    await render(
      <RadialMenu
        open
        onOpenChange={onOpenChange}
        x={400}
        y={300}
        aria-label="Actions"
        items={[
          {
            label: "Edit",
            onSelect: () => {
              onSelect("edit");
            },
          },
          {
            label: "Comment",
            onSelect: () => {
              onSelect("comment");
            },
          },
          { label: "", more: true },
        ]}
        moreItems={[{ label: "Everything else" }]}
      />,
    );
    await expect.element(page.getByRole("menuitem", { name: "Edit" })).toBeVisible();
    await focusMoved("Edit");
    await userEvent.keyboard("{ArrowRight}");
    await focusMoved("Comment");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => onSelect.mock.calls.length).toBe(1);
    expect(onSelect).toHaveBeenCalledWith("comment");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("opens the full menu from the More item", async () => {
    await render(
      <RadialMenu
        open
        onOpenChange={() => {}}
        x={400}
        y={300}
        aria-label="Actions"
        items={[{ label: "Edit" }, { label: "", more: true }]}
        moreItems={[{ label: "Everything else" }]}
      />,
    );
    await page.getByRole("menuitem", { name: "More" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Everything else" })).toBeVisible();
  });
});

describe("Tooltip", () => {
  it("shows on hover", async () => {
    await render(
      <Tooltip content="Select" kbd="V">
        <Button icon aria-label="Select tool">
          S
        </Button>
      </Tooltip>,
    );
    await page.getByRole("button", { name: "Select tool" }).hover();
    await expect.element(page.getByRole("tooltip")).toBeVisible();
  });

  it("shows on keyboard focus", async () => {
    await render(
      <Tooltip content="Select" kbd="V">
        <Button icon aria-label="Select tool">
          S
        </Button>
      </Tooltip>,
    );
    await userEvent.tab();
    await expect.element(page.getByRole("tooltip")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("tooltip")).not.toBeInTheDocument();
  });
});
