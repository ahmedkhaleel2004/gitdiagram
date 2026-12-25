import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Held {
  frames: Record<string, string[]>;
  currentTime: number;
}

/** A browser's paused animations, enough of them to say what is shown. */
const held = new Map<HTMLElement, Set<Held>>();
let registered = true;

function animate(this: HTMLElement, frames: Held["frames"]) {
  const own = held.get(this) ?? new Set<Held>();
  const animation = {
    frames,
    currentTime: 0,
    pause: vi.fn(),
    cancel: () => own.delete(animation),
  };
  held.set(this, own.add(animation));
  return animation;
}

function shown(element: HTMLElement, name: string): string {
  const animation = [...(held.get(element) ?? [])]
    .filter(({ frames }) => name in frames)
    .at(-1);
  if (!animation) return "";
  const [from, to] = animation.frames[name]!;
  // A property nobody registered jumps from one end to the other.
  if (!registered) return animation.currentTime < 500 ? from! : to!;
  const [low, high] = [parseFloat(from!), parseFloat(to!)];
  return `${low + (high - low) * (animation.currentTime / 1000)}${/%?$/.exec(from!)![0]}`;
}

describe("frameDial", () => {
  let element: HTMLElement;
  let writes: MutationObserver;
  const load = async () => {
    vi.resetModules();
    return (await import("./frame-style")).frameDial;
  };

  beforeEach(() => {
    held.clear();
    registered = true;
    element = document.createElement("i");
    writes = new MutationObserver(() => undefined);
    writes.observe(element, { attributes: true });
    vi.stubGlobal("getComputedStyle", (target: HTMLElement) => ({
      getPropertyValue: (name: string) => shown(target, name),
    }));
    Object.assign(HTMLElement.prototype, { animate });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });

  it("shows the value and writes no attribute", async () => {
    const frameDial = await load();
    frameDial(element, "--played", 0, 100, "%")(37.5);
    expect(shown(element, "--played")).toBe("37.5%");
    // Asked for again (the same key in a new carving), it is the same dial.
    frameDial(element, "--lx", -1.1, 1.1)("0.5");
    frameDial(element, "--lx", -1.1, 1.1)("-0.284");
    expect(Number(shown(element, "--lx"))).toBeCloseTo(-0.284, 9);
    // What tried the browser out is gone.
    expect(held.get(element)?.size).toBe(2);
    expect(writes.takeRecords()).toEqual([]);
  });

  it.each([
    [
      "no animations",
      () => Reflect.deleteProperty(HTMLElement.prototype, "animate"),
    ],
    ["no registered properties", () => (registered = false)],
    [
      "animations that can't be held",
      () => Object.assign(HTMLElement.prototype, { animate: () => ({}) }),
    ],
  ])("writes on the element in a browser with %s", async (_, given) => {
    given();
    const frameDial = await load();
    frameDial(element, "--played", 0, 100, "%")(37.5);
    frameDial(element, "--lx", -1.1, 1.1)("-0.284");
    expect(element.getAttribute("style")).toBe(
      "--played: 37.5%; --lx: -0.284;",
    );
  });
});
