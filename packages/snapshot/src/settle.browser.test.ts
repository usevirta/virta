import { describe, expect, it } from "vitest";
import { waitForPage } from "./settle";

/** A loaded document whose fonts finish loading after `ms`. */
function documentWithFonts(ms: number): Document {
  const ready = new Promise<FontFaceSet>((resolve) =>
    setTimeout(() => resolve(document.fonts), ms),
  );
  return { readyState: "complete", defaultView: window, fonts: { ready } } as unknown as Document;
}

describe("waitForPage", () => {
  it("waits for fonts longer than the idle timeout", async () => {
    const start = performance.now();
    await waitForPage(documentWithFonts(150), { idleTimeout: 10 });
    expect(performance.now() - start).toBeGreaterThanOrEqual(140);
  });

  it("bounds the wait for fonts with its own timeout", async () => {
    const start = performance.now();
    await waitForPage(documentWithFonts(5000), { idleTimeout: 10, fontsTimeout: 80 });
    const waited = performance.now() - start;
    expect(waited).toBeGreaterThanOrEqual(75);
    expect(waited).toBeLessThan(1000);
  });
});
