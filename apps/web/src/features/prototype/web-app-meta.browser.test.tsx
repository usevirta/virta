import { expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { useWebAppMeta } from "./web-app-meta";

function Viewer({ title, capable }: { title: string; capable: boolean }) {
  useWebAppMeta({ title, capable });
  return null;
}

function tags(name: string) {
  return Array.from(document.head.querySelectorAll<HTMLMetaElement>(`meta[name="${name}"]`));
}

it("themes both color schemes and restores the original title and colors", async ({
  onTestFinished,
}) => {
  const original = document.title;
  const themes = ["light", "dark"].map((scheme) => {
    const tag = document.createElement("meta");
    tag.name = "theme-color";
    tag.media = `(prefers-color-scheme: ${scheme})`;
    tag.content = scheme === "light" ? "#ffffff" : "#000000";
    document.head.append(tag);
    return tag;
  });
  onTestFinished(() => {
    for (const tag of themes) tag.remove();
  });
  const before = tags("theme-color").map((tag) => tag.outerHTML);
  const screen = await render(<Viewer title="Checkout" capable={false} />);
  expect(document.title).toBe("Checkout");
  const background = getComputedStyle(document.documentElement)
    .getPropertyValue("--viewer-bg")
    .trim();
  expect(background).not.toBe("");
  for (const tag of themes) expect(tag.content).toBe(background);
  expect(document.head.querySelector('meta[name*="mobile-web-app"]')).toBeNull();
  await screen.unmount();
  expect(document.title).toBe(original);
  expect(tags("theme-color").map((tag) => tag.outerHTML)).toEqual(before);
});

it("scopes home-screen metadata to shared views and preserves existing tags", async ({
  onTestFinished,
}) => {
  const original = document.createElement("meta");
  original.name = "apple-mobile-web-app-title";
  original.content = "Virta";
  document.head.append(original);
  onTestFinished(() => original.remove());
  const screen = await render(<Viewer title="Store" capable />);
  expect(tags("apple-mobile-web-app-capable").map((tag) => tag.content)).toEqual(["yes"]);
  expect(tags("mobile-web-app-capable").map((tag) => tag.content)).toEqual(["yes"]);
  expect(tags("apple-mobile-web-app-status-bar-style").map((tag) => tag.content)).toEqual([
    "black",
  ]);
  expect(original.content).toBe("Store");
  expect(document.head.querySelector('link[rel="manifest"]')).toBeNull();
  await screen.rerender(<Viewer title="Cart" capable />);
  expect(original.content).toBe("Cart");
  expect(document.title).toBe("Cart");
  await screen.unmount();
  expect(original.content).toBe("Virta");
  expect(Array.from(document.head.querySelectorAll('meta[name*="mobile-web-app"]'))).toEqual([
    original,
  ]);
});
