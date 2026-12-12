import { expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { Logo } from "./Logo";

it("names the standalone lockup and hides the decorative mark", async () => {
  const screen = await render(
    <div>
      <Logo variant="mark" size={26} decorative />
      <Logo variant="lockup" size={32} />
    </div>,
  );
  const logo = screen.getByRole("img", { name: "Virta" }).element();
  expect(logo.getAttribute("width")).toBe("104.39");
  expect(logo.querySelectorAll("circle")).toHaveLength(2);
  const mark = logo.previousElementSibling;
  expect(mark?.getAttribute("aria-hidden")).toBe("true");
  expect(mark?.getAttribute("width")).toBe("26");
  expect(mark?.querySelectorAll("circle")).toHaveLength(1);
});
