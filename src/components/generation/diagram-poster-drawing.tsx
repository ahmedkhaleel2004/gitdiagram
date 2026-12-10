import type { CSSProperties } from "react";
import { Expand } from "lucide-react";

import type { CarvedGeometry } from "~/components/e6/carved-geometry";
import { CarvedCanvas } from "~/components/mermaid-diagram-carved";
import {
  bestCropOf,
  CANVAS_PAD,
  canvasSize,
  carveCandidate,
  FIRST_DRAWING_ROOMS,
} from "~/components/mermaid-diagram-carving";
import type { FirstDrawing } from "~/features/diagram/first-drawing";
import { checkTextWidths, widthsMeasure } from "~/features/diagram/text-widths";
import { cn } from "~/lib/utils";

import viewer from "~/components/mermaid-diagram.module.css";
import styles from "./diagram-poster.module.css";
import workspace from "./workspace.module.css";

/*
 * The server's drawing of a stored diagram (diagram-poster.tsx): the
 * carving for a phone and for a desk, each in the viewer's own frame. Only
 * ever drawn on the server, so the browser never loads this.
 */

/** The viewer's opening zoom on a phone, below which the room crops. */
const PHONE_READING_SCALE = 0.55;
/** How much more than the room shows a phone's drawing keeps, each side
 *  (a room a little bigger or cropped a little elsewhere than the server's). */
const CROP_SLACK = 0.25;

function phoneCrop(geometry: CarvedGeometry) {
  const { width, height } = canvasSize(geometry);
  const { phone } = FIRST_DRAWING_ROOMS;
  const scale = Math.min(
    1,
    Math.max(
      PHONE_READING_SCALE,
      Math.min(phone.width / width, phone.height / height),
    ),
  );
  // As the page lays the keys out: offsetLeft and co., in whole pixels.
  const keys = geometry.tiles.map((tile) => {
    const x = Math.round(tile.x);
    const y = Math.round(tile.y);
    return {
      x,
      y,
      w: Math.round(tile.x + tile.w) - x,
      h: Math.round(tile.y + tile.h) - y,
      entry: tile.depth === 0,
    };
  });
  const w = phone.width / scale;
  const h = phone.height / scale;
  const crop = bestCropOf(keys, w, h, width, height);
  return {
    ...crop,
    // What the room shows of the canvas, with room to spare.
    shown: {
      x: crop.x - w * CROP_SLACK,
      y: crop.y - h * CROP_SLACK,
      w: w * (1 + CROP_SLACK * 2),
      h: h * (1 + CROP_SLACK * 2),
    },
  };
}

const px = (value: number) => `${value}px`;

function Phone({ geometry }: { geometry: CarvedGeometry }) {
  const { width, height } = canvasSize(geometry);
  const crop = phoneCrop(geometry);
  return (
    <div
      className={cn(
        "w-full p-4",
        viewer.canvasHost,
        workspace.chart,
        styles.phone,
      )}
      data-look="carved"
      data-zooming="false"
    >
      <div
        className={cn(
          "relative h-full touch-pan-x touch-pan-y select-none [&_*]:select-none",
          viewer.phoneRoom,
          styles.room,
        )}
        data-phone-room=""
      >
        <div
          className={cn("text-foreground mx-auto", styles.phoneDrawing)}
          style={
            {
              "--pw": px(width),
              "--ph": px(height),
              "--crop-x": px(crop.x),
              "--crop-y": px(crop.y),
            } as CSSProperties
          }
        >
          <CarvedCanvas
            geometry={geometry}
            rise={false}
            reading
            still
            only={crop.shown}
          />
        </div>
      </div>
      {/* The way in to the full-screen viewer, where the viewer puts it:
          it works once the page's code has run (and is not shown without). */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className={`e6-key-quiet ${viewer.explore} ${styles.explore}`}
      >
        <Expand size={16} strokeWidth={2.3} aria-hidden="true" />
        <span>Explore diagram</span>
        <small>Pinch, pan, open files</small>
      </button>
    </div>
  );
}

/**
 * A key's centre in its plane as the lamp reads it (offsetLeft and
 * offsetWidth: whole pixels), for the lamp's sums (diagram-poster.module.css).
 */
function lampFrom(tile: CarvedGeometry["tiles"][number]): CSSProperties {
  const x = Math.round(tile.x);
  const y = Math.round(tile.y);
  return {
    "--kx": px(x + (Math.round(tile.x + tile.w) - x) / 2),
    "--ky": px(y + (Math.round(tile.y + tile.h) - y) / 2),
  } as CSSProperties;
}

function Desk({ geometry }: { geometry: CarvedGeometry }) {
  const { width, height } = canvasSize(geometry);
  return (
    <div
      className={cn(
        "w-full p-4",
        viewer.canvasHost,
        viewer.frame,
        workspace.chart,
        styles.desk,
      )}
      data-look="carved"
      data-zooming="true"
      style={{ "--pw": px(width), "--ph": px(height) } as CSSProperties}
    >
      <div
        className={cn(
          "relative h-full overflow-hidden select-none [&_*]:select-none",
          viewer.phoneRoom,
        )}
        data-diagram-viewer=""
      >
        <div
          className={cn("text-foreground", styles.deskDrawing)}
          style={
            {
              // Where the plane sits in the canvas (CarvedCanvas).
              "--plane-x": px(CANVAS_PAD - geometry.bounds.x0),
              "--plane-y": px(CANVAS_PAD - geometry.bounds.y0),
            } as CSSProperties
          }
        >
          <CarvedCanvas
            geometry={geometry}
            rise={false}
            reading
            still
            tileStyle={lampFrom}
          />
        </div>
      </div>
    </div>
  );
}

/** Both drawings, or none when the widths do not check out (the page's
 *  server checked them already: first-drawing.ts). */
export function PosterDrawing({ drawing }: { drawing: FirstDrawing }) {
  const checked = checkTextWidths(
    drawing.text,
    drawing.layout,
    drawing.text.size,
  );
  if (!checked.widths) return null;
  const measure = widthsMeasure(checked.widths);
  const carve = (index: number) =>
    carveCandidate(drawing.layout, drawing.candidates[index]!, measure);
  return (
    <>
      <Phone geometry={carve(drawing.phone)} />
      <Desk geometry={carve(drawing.desk)} />
    </>
  );
}
