import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectSmart } from "./smart-animate";

class Box {
  vid = "element1";
  rect = { x: 0, y: 0, width: 10, height: 10 };
  visibility = "visible";
  opacity = "1";
  parentElement: Box | null = null;
  childNodes = [{ nodeType: 3, textContent: "Hello" }];
  getAttribute(name: string) {
    return name === "data-vid" ? this.vid : null;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  getPropertyValue() {
    return "";
  }
}
class ImageBox extends Box {}
class VideoBox extends Box {}
class CanvasBox extends Box {}

beforeEach(() => {
  vi.stubGlobal("HTMLImageElement", ImageBox);
  vi.stubGlobal("HTMLVideoElement", VideoBox);
  vi.stubGlobal("HTMLCanvasElement", CanvasBox);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const url = "data:image/webp;base64,QQ==";
function collect(nodes: Box[], encode = () => url) {
  return collectSmart({
    innerWidth: 100,
    innerHeight: 100,
    getComputedStyle: (node: Box) => node,
    document: {
      querySelectorAll: () => nodes,
      createElement: () => ({
        getContext: () => ({ drawImage: vi.fn() }),
        toDataURL: encode,
      }),
    },
  } as unknown as Window);
}

it("keeps partially visible boxes, direct text and inherited opacity", () => {
  const box = new Box();
  box.rect.x = -5;
  box.opacity = "0.5";
  box.parentElement = Object.assign(new Box(), { opacity: "0.4" });
  box.childNodes.push({ nodeType: 1, textContent: "Child" });
  const excluded = [
    { width: 0 },
    { height: 0 },
    { x: 100 },
    { y: 100 },
    { x: -10 },
    { y: -10 },
  ].map((rect) => {
    const node = new Box();
    Object.assign(node.rect, rect);
    return node;
  });
  expect(
    collect([
      ...excluded,
      Object.assign(new Box(), { vid: "invalid" }),
      Object.assign(new Box(), { visibility: "hidden" }),
      box,
    ]),
  ).toMatchObject([{ x: -5, text: "Hello", opacity: 0.2 }]);
});

it("rejects excessive scans, visible counts, text and CSS without partial results", () => {
  const hidden = Object.assign(new Box(), { visibility: "hidden" });
  const nodes = [...Array<Box>(2600).fill(hidden), ...Array<Box>(400).fill(new Box())];
  expect(collect(nodes)).toHaveLength(400);
  expect(collect([...nodes, hidden])).toEqual([]);
  expect(collect(Array<Box>(401).fill(new Box()))).toEqual([]);
  const long = new Box();
  long.childNodes[0]!.textContent = "x".repeat(4096);
  expect(collect([long])).toHaveLength(1);
  long.childNodes.push({ nodeType: 3, textContent: "x" });
  expect(collect([new Box(), long])).toEqual([]);
  const styled = new Box();
  styled.getPropertyValue = () => "x".repeat(200);
  expect(collect([new Box(), styled])).toEqual([]);
});

it("skips tainted and oversized pixels and keeps collecting subsequent media", () => {
  const encode = vi
    .fn(() => url)
    .mockImplementationOnce(() => {
      throw new DOMException("Tainted", "SecurityError");
    })
    .mockReturnValueOnce(url.padEnd(128001, "A"));
  const elements = collect([new Box(), new ImageBox(), new VideoBox(), new CanvasBox()], encode);
  expect(encode).toHaveBeenCalledTimes(3);
  expect(elements.map((element) => element.image)).toEqual([undefined, undefined, undefined, url]);
});

it("discards the entire collection only when accepted media exceed the total budget", () => {
  const images = Array.from({ length: 4 }, () => new ImageBox());
  const encode = () => url.padEnd(128000, "A");
  expect(collect(images, encode)).toHaveLength(4);
  expect(collect([...images, new CanvasBox()], encode)).toEqual([]);
});
