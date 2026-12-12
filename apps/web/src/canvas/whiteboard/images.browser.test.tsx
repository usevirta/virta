import { BOARD } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { assetFixture, fakeProjectAssets } from "../../panels/left/assets/assets-test-utils";
import { jsonResponse } from "../../test/fake-fetch";
import { renderWhiteboard } from "./whiteboard-test-utils";

it("prevents file navigation without uploading on a read-only board", async () => {
  const { store, calls, puts } = fakeProjectAssets();
  const { selection } = await renderWhiteboard([], { assets: store, readOnly: true });
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File(["hello"], "hero.png", { type: "image/png" }));
  const root = document.querySelector(".cv")!;
  for (const type of ["dragover", "drop"]) {
    const event = new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true });
    root.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
  expect(dataTransfer.dropEffect).toBe("none");
  expect(calls.some((call) => call.url.endsWith("/upload-requests"))).toBe(false);
  expect(puts).toHaveLength(0);
  expect(selection.getSnapshot()).toHaveLength(0);
});

it("uploads an image dropped on the board and stores only its asset id", async () => {
  const asset = assetFixture({ id: crypto.randomUUID() });
  const { store, puts, calls } = fakeProjectAssets({
    routes: {
      "POST /assets/upload-requests": jsonResponse({
        uploadId: crypto.randomUUID(),
        status: "upload",
        upload: { url: "https://storage.test/staging", method: "PUT", headers: {} },
      }),
      "POST /assets/confirm": jsonResponse(asset, { status: 201 }),
    },
  });
  const { project, selection, camera } = await renderWhiteboard([], { assets: store });
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(new File(["hello"], "hero.png", { type: "image/png" }));
  const root = document.querySelector(".cv")!;
  const { left, top } = root.getBoundingClientRect();
  root.dispatchEvent(
    new DragEvent("drop", {
      dataTransfer,
      clientX: left + 50,
      clientY: top + 60,
      bubbles: true,
      cancelable: true,
    }),
  );
  await expect.poll(() => selection.getSnapshot().length).toBe(1);
  expect(puts).toHaveLength(1);
  await expect
    .poll(() => document.querySelector(".wb-image img")?.getAttribute("src"))
    .toContain("data:image/");
  camera.setCamera({ x: 0, y: 0, zoom: 0.1 });
  await expect
    .poll(() => calls.filter((call) => call.url.endsWith("/asset-urls")).at(-1)?.body)
    .toMatchObject({ variant: "256", ids: [asset.id] });
  expect(project.boards.at(BOARD)?.record("nodes")?.get(selection.getSnapshot()[0]!)).toMatchObject(
    { type: "image", assetId: asset.id, x: 50, y: 60 },
  );
});

it("commits one smoothed pen stroke after release and selects it", async () => {
  const { project, tools, selection } = await renderWhiteboard([], {
    mode: "focus",
    theme: "dark",
  });
  tools.set("pen");
  const layer = document.querySelector<HTMLElement>("[data-tool-layer=whiteboard]")!;
  await expect.poll(() => layer.classList.contains("ftl--active")).toBe(true);
  const { left, top } = layer.getBoundingClientRect();
  const pointer = (type: string, x: number, y: number) =>
    layer.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        button: 0,
        clientX: left + x,
        clientY: top + y,
      }),
    );
  pointer("pointerdown", 20, 50);
  pointer("pointermove", 40, 20);
  expect(selection.getSnapshot()).toHaveLength(0);
  pointer("pointerup", 60, 50);
  expect(tools.getSnapshot()).toBe("select");
  const [id] = selection.getSnapshot();
  expect(project.boards.at(BOARD)?.record("nodes")?.get(id!)).toMatchObject({
    type: "freehand",
    points: [0, 30, 20, 0, 40, 30],
  });
  await expect
    .poll(() => document.querySelector('[data-node-type="freehand"] path')?.getAttribute("d"))
    .toContain("Q");
  const path = document.querySelector('[data-node-type="freehand"] path')!;
  expect(path.getAttribute("vector-effect")).toBe("non-scaling-stroke");
  expect(path.getAttribute("stroke-width")).toBe("4");
});
