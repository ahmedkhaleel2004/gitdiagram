import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createViewport, type Viewport } from "./viewport";

// jsdom has no layout: a 600 by 400 stage and a drawing of 1200 by 800.
let stage: HTMLElement;
let canvas: HTMLElement;
let viewport: Viewport;

beforeEach(() => {
  stage = document.createElement("div");
  canvas = document.createElement("div");
  canvas.innerHTML = '<svg viewBox="0 0 1200 800"></svg>';
  stage.append(canvas);
  document.body.append(stage);
  vi.spyOn(stage, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(stage, "clientHeight", "get").mockReturnValue(400);
  viewport = createViewport(stage, canvas);
  viewport.setTouchPanning(true);
  viewport.fit("whole");
  viewport.step(1);
  viewport.step(1);
});

afterEach(() => {
  viewport.destroy();
  stage.remove();
  vi.restoreAllMocks();
});

const at = () => canvas.style.transform;

function pointer(
  type: "down" | "move" | "up",
  id: number,
  x: number,
  y: number,
  { pointerType = "touch", buttons = type === "up" ? 0 : 1 } = {},
) {
  stage.dispatchEvent(
    Object.assign(
      new MouseEvent(`pointer${type}`, { clientX: x, clientY: y, buttons }),
      { pointerId: id, pointerType },
    ),
  );
}

describe("the chat view's pan and zoom", () => {
  it("lets go of a mouse whose button was released outside the stage", () => {
    const mouse = { pointerType: "mouse" };
    const before = at();
    pointer("down", 1, 598, 200, mouse);
    pointer("move", 1, 599, 200, mouse);
    // Back over the diagram with no button held.
    pointer("move", 1, 500, 200, { ...mouse, buttons: 0 });
    pointer("move", 1, 400, 200, { ...mouse, buttons: 0 });
    expect(at()).toBe(before);
    pointer("down", 1, 300, 200, mouse);
    pointer("move", 1, 280, 200, mouse);
    expect(at()).not.toBe(before);
  });

  it("zooms a pinch about the point between the fingers, which they carry along", () => {
    const read = () => {
      const [, x, y, scale] =
        /translate3d\((.*?)px, (.*?)px.*scale\((.*?)\)/.exec(at())!;
      return { x: Number(x), y: Number(y), scale: Number(scale) };
    };
    const before = read();
    pointer("down", 1, 200, 200);
    pointer("down", 2, 300, 200);
    pointer("move", 2, 340, 220);
    const after = read();
    expect(after.scale / before.scale).toBeCloseTo(Math.hypot(140, 20) / 100);
    // What was between the fingers (250, 200) is still there (270, 210).
    expect((270 - after.x) / after.scale).toBeCloseTo(
      (250 - before.x) / before.scale,
    );
    expect((210 - after.y) / after.scale).toBeCloseTo(
      (200 - before.y) / before.scale,
    );
  });

  it("goes on moving the diagram with the finger left after a pinch", () => {
    pointer("down", 1, 200, 200);
    pointer("down", 2, 300, 200);
    pointer("move", 2, 320, 200);
    pointer("up", 1, 200, 200);
    const pinched = at();
    pointer("move", 2, 320, 200);
    expect(at()).toBe(pinched);
    pointer("move", 2, 290, 200);
    expect(at()).not.toBe(pinched);
  });

  it("can still be stepped out to the whole diagram in a smaller stage", () => {
    vi.spyOn(stage, "clientWidth", "get").mockReturnValue(200);
    viewport.refit();
    for (let step = 0; step < 30; step++) viewport.step(-1);
    const scale = Number(/scale\(([\d.]+)\)/.exec(at())?.[1]);
    expect(scale * 1200).toBeLessThanOrEqual(200);
  });
});
