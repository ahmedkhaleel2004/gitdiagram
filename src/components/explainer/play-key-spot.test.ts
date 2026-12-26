// @vitest-environment node
import { describe, expect, it } from "vitest";

import { pickKeySpot } from "./play-key-spot";

const frame = { width: 1000, height: 562.5 };
const key = { width: 160, height: 44 };

describe("pickKeySpot", () => {
  it("stands in the bottom's middle when nothing is there", () => {
    const spot = pickKeySpot(frame, key, [
      { left: 100, top: 60, width: 800, height: 380 },
    ]);
    expect(spot.x * frame.width).toBeCloseTo((1000 - 160) / 2);
    expect(spot.y * frame.height).toBeCloseTo(562.5 - 18 - 44);
  });

  it("moves to a free corner when a card reaches the bottom's middle", () => {
    const spot = pickKeySpot(frame, key, [
      { left: 300, top: 300, width: 400, height: 250 },
    ]);
    // The bottom right is free.
    expect(spot.x * frame.width).toBeCloseTo(1000 - 18 - 160);
    expect(spot.y * frame.height).toBeCloseTo(562.5 - 18 - 44);
  });

  it("keeps off a caption along the bottom", () => {
    const spot = pickKeySpot(frame, key, [
      { left: 40, top: 480, width: 920, height: 50 },
      { left: 30, top: 20, width: 260, height: 30 },
    ]);
    // Only the top right is left.
    expect(spot.x * frame.width).toBeCloseTo(1000 - 18 - 160);
    expect(spot.y * frame.height).toBeCloseTo(18);
  });

  it("shrinks to its round button where only that fits", () => {
    const spot = pickKeySpot(frame, key, [
      // Cards down to the bottom, and a pill along the top short of the corner.
      { left: 30, top: 90, width: 940, height: 450 },
      { left: 400, top: 30, width: 480, height: 30 },
    ]);
    expect(spot.compact).toBe(true);
    expect(spot.x * frame.width).toBeCloseTo(1000 - 18 - 44);
    expect(spot.y * frame.height).toBeCloseTo(18);
  });

  it("takes the least covered place when every one is covered", () => {
    const spot = pickKeySpot(frame, key, [
      { left: 0, top: 0, width: 1000, height: 562.5 },
      { left: 400, top: 450, width: 200, height: 100 },
    ]);
    expect(spot.compact).toBe(true);
    expect(spot.x * frame.width).not.toBeCloseTo((1000 - 44) / 2);
  });
});
