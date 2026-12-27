// Paints a diagram's PNG off the page's own thread (carved-png.ts).
import type { CarvedGeometry } from "~/components/e6/carved-geometry";
import {
  encodePicture,
  paintPicture,
  type PngPicture,
} from "~/features/diagram/png-paint";
import { paintCarving, type Palette } from "./carved-paint";

export interface PaintRequest {
  geometry: CarvedGeometry;
  palette: Palette;
  origin: { x: number; y: number };
  picture: PngPicture;
}

export type PaintAnswer =
  { png: Blob; error?: undefined } | { png?: undefined; error: string };

const scope = self as unknown as {
  fonts: FontFaceSet;
  onmessage: ((event: MessageEvent<PaintRequest>) => void) | null;
  postMessage(message: PaintAnswer): void;
};

/** The page's fonts, as many of their files as this diagram's words need. */
async function loadFonts({ geometry, palette }: PaintRequest) {
  for (const { family, source, descriptors } of palette.faces)
    scope.fonts.add(new FontFace(family, source, descriptors));
  const words = JSON.stringify([
    geometry.tiles.map(({ title, file }) => [title, file]),
    geometry.labels.map(({ text }) => text),
    geometry.pockets.map(({ label }) => label.toUpperCase()),
  ]);
  const { title, file, label, group } = palette.fonts;
  await Promise.all([
    scope.fonts.load(`600 12px ${title}`, `${words}…`),
    ...[file, label, group].map((family) =>
      scope.fonts.load(`400 12px ${family}`, `${words}…`),
    ),
  ]);
}

async function paint(request: PaintRequest): Promise<Blob> {
  await loadFonts(request);
  const { geometry, palette, origin, picture } = request;
  return encodePicture(
    await paintPicture(picture, (context, scale) =>
      paintCarving(context, geometry, palette, scale, origin),
    ),
  );
}

scope.onmessage = ({ data }) => {
  paint(data).then(
    (png) => scope.postMessage({ png }),
    (error: unknown) =>
      scope.postMessage({
        error: error instanceof Error ? error.message : "Unknown error.",
      }),
  );
};
