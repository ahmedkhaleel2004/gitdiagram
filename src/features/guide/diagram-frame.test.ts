// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { Measure } from "~/components/e6/carved-geometry";

import { frameDiagram } from "./diagram-frame";
import { articleLayout } from "./layouts";

const PER_CHARACTER = { title: 7.1, file: 6.3, label: 6.1, group: 6.6 };
const measure: Measure = (text, kind) => text.length * PER_CHARACTER[kind];

describe("a diagram always cropped", () => {
  const express = articleLayout("expressjs/express")!;
  const phone = { readable: 0.68, cropZoom: 0.72, maxHeight: 480 };

  it("zooms out a little on a large phone to show four parts or more", () => {
    const frame = frameDiagram(express, measure, 390, { ...phone, crop: true });
    expect(frame.shown).toBeGreaterThanOrEqual(4);
    expect(frame.zoom).toBeGreaterThanOrEqual(phone.readable * 0.95);
  });

  it("is a crop even where the whole of it reads", () => {
    const sizes = { readable: 0.1, cropZoom: 0.86, maxHeight: 880 };
    expect(frameDiagram(express, measure, 900, sizes).cropped).toBe(false);
    expect(
      frameDiagram(express, measure, 900, { ...sizes, crop: true }).cropped,
    ).toBe(true);
  });
});
