import {
  encodePicture,
  getExportFooter,
  type PaintDrawing,
  paintPicture,
  type PngPicture,
} from "./png-paint";

const PNG_EXPORT_SCALE = 4;
const MAX_PNG_EXPORT_DIMENSION = 16_000;
// A 120M-pixel canvas is ~480 MB of RGBA; a bigger one is halved until it fits.
const MAX_PNG_EXPORT_PIXELS = 120_000_000;
// iPhone and iPad Safari refuse (or silently blank) canvases over 16.7M pixels.
const MAX_MOBILE_WEBKIT_PIXELS = 16_000_000;

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.download = filename;
  anchor.href = url;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function isMobileWebKit() {
  if (typeof navigator === "undefined") return false;
  return (
    /iP(hone|od|ad)/.test(navigator.userAgent) ||
    (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1)
  );
}

/**
 * Pixels per diagram unit: 4x for ordinary diagrams, never over ~16k pixels a
 * side or the device's canvas budget. The page's zoom never enters into it.
 */
export function getPngExportScale(
  width: number,
  height: number,
  maxPixels = isMobileWebKit()
    ? MAX_MOBILE_WEBKIT_PIXELS
    : MAX_PNG_EXPORT_PIXELS,
) {
  return Math.min(
    PNG_EXPORT_SCALE,
    MAX_PNG_EXPORT_DIMENSION / width,
    MAX_PNG_EXPORT_DIMENSION / height,
    Math.sqrt(maxPixels / (width * height)),
  );
}

/** Something the PNG export can draw: its size, in diagram units, and how. */
export interface PngDrawing {
  width: number;
  height: number;
  /**
   * Paints the diagram in diagram units: the context is already scaled by
   * `scale` (pixels per unit). Leave its state as you found it.
   */
  draw: PaintDrawing;
  /**
   * Paints the whole picture off the page's own thread, where the browser
   * can: a big one holds the thread it is painted on for seconds.
   */
  paintApart?: (picture: PngPicture) => Promise<Blob>;
}

async function renderPng(
  drawing: PngDrawing,
  picture: PngPicture,
): Promise<Blob> {
  if (drawing.paintApart) {
    try {
      return await drawing.paintApart(picture);
    } catch (error) {
      console.warn(
        "[gitdiagram] The PNG could not be painted in a worker; painting it on the page.",
        error,
      );
    }
  }
  const canvas = await paintPicture(picture, drawing.draw);
  return encodePicture(canvas);
}

/** "owner-repo-diagram.png": a name that says whose diagram it is. */
export function diagramFileName(repository: string) {
  const slug = repository
    .split("/")
    .map((part) => part.replace(/[^\w.-]+/g, "-").replace(/^[.-]+|[.-]+$/g, ""))
    .filter(Boolean)
    .join("-");
  return `${slug ? `${slug}-` : ""}diagram.png`;
}

/**
 * Downloads `drawing` as owner-repo-diagram.png: up to 4x, with a link strip
 * to the repository's page under it.
 */
export async function exportDiagramPng(
  drawing: PngDrawing,
  background: string,
  repository: string,
): Promise<void> {
  const { width, height } = drawing;
  if (!(width > 0) || !(height > 0)) {
    throw new Error("Diagram has no exportable dimensions.");
  }
  let scale = getPngExportScale(
    width,
    height + getExportFooter(width, height).height,
  );

  // A browser that cannot hold the canvas fails to encode it: try at half the
  // resolution before giving up.
  for (;;) {
    try {
      const png = await renderPng(drawing, {
        width,
        height,
        scale,
        background,
        footerText: `gitdiagram.com/${repository}`,
      });
      downloadBlob(png, diagramFileName(repository));
      return;
    } catch (error) {
      if (scale / 2 < 1) throw error;
      scale /= 2;
    }
  }
}
