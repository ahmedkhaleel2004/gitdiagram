/*
 * A diagram's PNG, painted: the background, the drawing and the link strip
 * under it. Used on the page (export.ts) and in a worker
 * (components/generation/carved-png.worker.ts), so nothing here may count on
 * the page being there.
 */

export type PaintContext =
  CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type PaintCanvas = HTMLCanvasElement | OffscreenCanvas;

export type PaintDrawing = (
  context: PaintContext,
  scale: number,
) => void | Promise<void>;

/** What to paint around a drawing: sizes in diagram units. */
export interface PngPicture {
  width: number;
  height: number;
  /** Pixels per diagram unit. */
  scale: number;
  background: string;
  footerText: string;
}

export function newCanvas(width: number, height: number): PaintCanvas {
  if (typeof document === "undefined")
    return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** The link strip under the diagram, in diagram units. */
export function getExportFooter(width: number, height: number) {
  const fontSize = Math.min(24, Math.max(12, Math.max(width, height) * 0.007));
  return { fontSize, height: Math.round(fontSize * 2.2) };
}

// Muted text that reads on the diagram's own background, light or dark.
function footerTextColor(backgroundColor: string) {
  const channels = backgroundColor.match(/\d+(\.\d+)?/g)?.map(Number);
  if (!channels || channels.length < 3) return "rgba(0, 0, 0, 0.5)";
  const [red, green, blue] = channels as [number, number, number];
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return luminance < 128 ? "rgba(255, 255, 255, 0.6)" : "rgba(0, 0, 0, 0.5)";
}

export async function paintPicture(
  { width, height, scale, background, footerText }: PngPicture,
  draw: PaintDrawing,
): Promise<PaintCanvas> {
  const footer = getExportFooter(width, height);
  const canvas = newCanvas(
    Math.max(1, Math.floor(width * scale)),
    Math.max(1, Math.floor((height + footer.height) * scale)),
  );
  try {
    const context = canvas.getContext("2d") as PaintContext | null;
    if (!context) throw new Error("Unable to create an image export canvas.");

    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.scale(scale, scale);
    await draw(context, scale);
    context.fillStyle = footerTextColor(background);
    context.font = `500 ${footer.fontSize}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`;
    context.textAlign = "right";
    context.textBaseline = "middle";
    // Shrink a long link around its right edge. fillText's maxWidth can
    // squeeze just the horizontal axis, making the address hard to read.
    const inset = Math.min(footer.fontSize * 1.2, width / 4);
    const room = width - 2 * inset;
    const textWidth = context.measureText(footerText).width;
    context.translate(width - inset, height + footer.height / 2);
    if (textWidth > room) {
      const fit = room / textWidth;
      context.scale(fit, fit);
    }
    context.fillText(footerText, 0, 0);
    return canvas;
  } catch (error) {
    release(canvas);
    throw error;
  }
}

/** The canvas as a PNG; its memory is given back at once. */
export async function encodePicture(canvas: PaintCanvas): Promise<Blob> {
  try {
    const png =
      "convertToBlob" in canvas
        ? await canvas.convertToBlob({ type: "image/png" })
        : // Asynchronous, avoiding the large synchronous base64 string
          // toDataURL creates for high-resolution diagrams.
          await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, "image/png"),
          );
    if (!png) throw new Error("Unable to encode diagram PNG.");
    return png;
  } finally {
    release(canvas);
  }
}

// Waiting for GC can leave two large canvases competing for Safari's budget
// when a smaller one is tried next.
function release(canvas: PaintCanvas) {
  canvas.width = canvas.height = 0;
}
