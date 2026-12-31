import { afterEach, describe, expect, it, vi } from "vitest";

import {
  diagramFileName,
  exportDiagramPng,
  getPngExportScale,
} from "~/features/diagram/export";
import { getExportFooter } from "~/features/diagram/png-paint";

function setup({
  width = 100,
  height = 50,
  failEncodes = 0,
}: { width?: number; height?: number; failEncodes?: number } = {}) {
  const canvases: HTMLCanvasElement[] = [];
  const sizes: { width: number; height: number }[] = [];
  const context = {
    fillRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 160 })),
    translate: vi.fn(),
    fillStyle: "",
    font: "",
    textAlign: "",
    textBaseline: "",
    scale: vi.fn(),
  };
  const pngBlob = new Blob(["png"], { type: "image/png" });
  let failures = failEncodes;
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((
    tagName: string,
    options?: ElementCreationOptions,
  ) => {
    if (tagName !== "canvas") return createElement(tagName, options);
    const canvas = createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(canvas, "toBlob").mockImplementation((callback) => {
      sizes.push({ width: canvas.width, height: canvas.height });
      const fail = failures > 0;
      failures -= 1;
      queueMicrotask(() => callback(fail ? null : pngBlob));
    });
    canvases.push(canvas);
    return canvas;
  }) as typeof document.createElement);
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => undefined);
  let urls = 0;
  const createObjectURL = vi.fn(() => `blob:${(urls += 1)}`);
  const revokeObjectURL = vi.fn();
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: createObjectURL },
    revokeObjectURL: { configurable: true, value: revokeObjectURL },
  });
  const drawing = { width, height, draw: vi.fn() };
  return { drawing, canvases, sizes, context, click, revokeObjectURL };
}

describe("exportDiagramPng", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("draws at four times the diagram's size and downloads it under its name", async () => {
    const page = setup();
    const downloads: string[] = [];
    page.click.mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });

    await exportDiagramPng(page.drawing, "white", "acme/demo");

    expect(page.sizes[0]!.width).toBe(400);
    expect(page.context.scale).toHaveBeenCalledWith(4, 4);
    expect(page.drawing.draw).toHaveBeenCalledTimes(1);
    expect(page.drawing.draw).toHaveBeenCalledWith(page.context, 4);
    expect(downloads).toEqual(["acme-demo-diagram.png"]);
    expect(page.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it("refuses a drawing without a size", async () => {
    const page = setup({ width: 0 });
    await expect(
      exportDiagramPng(page.drawing, "white", "acme/demo"),
    ).rejects.toThrow("Diagram has no exportable dimensions.");
  });

  it("adds a link strip under the diagram, in the background's own colors", async () => {
    const page = setup({ width: 300 });
    const filled: string[] = [];
    page.context.fillRect.mockImplementation(() =>
      filled.push(page.context.fillStyle),
    );
    await exportDiagramPng(page.drawing, "rgb(31, 38, 49)", "acme/demo");

    const footer = getExportFooter(300, 50);
    expect(page.sizes[0]!.height).toBe((50 + footer.height) * 4);
    // One fill, in the background's color, covers diagram and strip alike.
    expect(page.context.fillRect).toHaveBeenCalledWith(
      0,
      0,
      1200,
      (50 + footer.height) * 4,
    );
    expect(filled).toEqual(["rgb(31, 38, 49)"]);
    expect(page.context.translate).toHaveBeenCalledWith(
      300 - footer.fontSize * 1.2,
      50 + footer.height / 2,
    );
    expect(page.context.fillText).toHaveBeenCalledWith(
      "gitdiagram.com/acme/demo",
      0,
      0,
    );
    expect(page.context.scale).toHaveBeenCalledTimes(1);
    expect(page.context.textAlign).toBe("right");
    // Light text on a dark background.
    expect(page.context.fillStyle).toBe("rgba(255, 255, 255, 0.6)");
  });

  it.each([
    { width: 136, height: 316, linkWidth: 268, right: 121.6, fit: 0.4 },
    // On a tall drawing the usual margins can be wider than the drawing.
    { width: 48, height: 3600, linkWidth: 480, right: 36, fit: 0.05 },
  ])(
    "fits the whole link without distortion on a $width × $height drawing",
    async ({ width, height, linkWidth, right, fit }) => {
      const { drawing, context } = setup({ width, height });
      context.measureText.mockReturnValue({ width: linkWidth });
      const repository = "acme/architecture-diagram-generator";
      await exportDiagramPng(drawing, "white", repository);

      expect(context.translate).toHaveBeenCalledWith(
        right,
        height + getExportFooter(width, height).height / 2,
      );
      expect(context.scale.mock.calls).toEqual([
        [4, 4],
        [expect.closeTo(fit), expect.closeTo(fit)],
      ]);
      expect(context.fillText).toHaveBeenCalledWith(
        `gitdiagram.com/${repository}`,
        0,
        0,
      );
    },
  );

  it("uses muted dark text on a light background", async () => {
    const page = setup();
    await exportDiagramPng(page.drawing, "rgb(243, 232, 255)", "acme/demo");
    expect(page.context.fillStyle).toBe("rgba(0, 0, 0, 0.5)");
  });

  it("includes the footer in the phone pixel budget and releases the image after encoding", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("iPhone");
    const page = setup({ width: 2500, height: 1800 });
    await exportDiagramPng(page.drawing, "white", "owner/repo");
    const { width, height } = page.sizes[0]!;
    expect(width * height).toBeLessThanOrEqual(16_000_000);
    expect(width * height).toBeGreaterThan(15_950_000);
    expect(page.canvases[0]!.width).toBe(0);
  });

  it("halves the resolution when the browser cannot encode the canvas", async () => {
    const page = setup({ failEncodes: 1 });
    await exportDiagramPng(page.drawing, "white", "acme/demo");
    expect(page.sizes.map((canvas) => canvas.width)).toEqual([400, 200]);
    expect(page.canvases.every((canvas) => canvas.width === 0)).toBe(true);
    expect(page.click).toHaveBeenCalledTimes(1);
  });

  it("gives up below one pixel per unit", async () => {
    const page = setup({ failEncodes: 10 });
    await expect(
      exportDiagramPng(page.drawing, "white", "acme/demo"),
    ).rejects.toThrow("Unable to encode diagram PNG.");
    expect(page.sizes.map((canvas) => canvas.width)).toEqual([400, 200, 100]);
    expect(page.click).not.toHaveBeenCalled();
  });
});

describe("getPngExportScale", () => {
  it("renders ordinary diagrams at 4x", () => {
    expect(getPngExportScale(2500, 1800)).toBe(4);
    expect(getPngExportScale(4000, 3000)).toBeCloseTo(
      Math.sqrt(120_000_000 / (4000 * 3000)),
    );
  });

  it("keeps large diagrams at 2x or more, under 16k pixels a side", () => {
    expect(getPngExportScale(4400, 800)).toBeCloseTo(16_000 / 4400);
    expect(getPngExportScale(5000, 2400)).toBeGreaterThanOrEqual(2);
    expect(getPngExportScale(12_000, 1000) * 12_000).toBeLessThanOrEqual(
      16_000,
    );
  });
});

describe("diagramFileName", () => {
  it("names the file after the repository", () => {
    expect(diagramFileName("fastapi/fastapi")).toBe(
      "fastapi-fastapi-diagram.png",
    );
    expect(diagramFileName("vercel/next.js")).toBe(
      "vercel-next.js-diagram.png",
    );
  });
});
