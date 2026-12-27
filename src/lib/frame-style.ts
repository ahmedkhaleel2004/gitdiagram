/** The clock of a dial's animation, from one end to the other. */
const TURN = 1000;

/** Each element's dials, by the custom property they turn. */
const dials = new WeakMap<HTMLElement, Map<string, Animation>>();
/** Whether this browser turns them, asked once a visit for each property. */
const turning = new Map<string, boolean>();

function hold(element: HTMLElement, name: string, from: string, to: string) {
  const animation = element.animate(
    { [name]: [from, to] },
    { duration: TURN, fill: "both" },
  );
  animation.pause();
  return animation;
}

/**
 * Sets a custom property that changes on every frame of a movement (the
 * lamp's light, a film's place) without touching the element's `style`
 * attribute.
 *
 * Session replay (docs/operations/posthog.md) observes every attribute: it
 * compares, packs and sends each write on the page's own thread, and counts a
 * click followed by one as answered. A paused animation from `from` to `to`,
 * moved by its clock, shows the same and changes no attribute, so a recording
 * has the element at rest: only for what a recording can do without.
 *
 * The property is a number or a percentage registered with `@property`. A
 * browser that can't do this gets the plain writes.
 */
export function frameDial(
  element: HTMLElement,
  name: string,
  from: number,
  to: number,
  unit: "" | "%" = "",
): (value: number | string) => void {
  const ends = [`${from}${unit}`, `${to}${unit}`] as const;
  let turns = turning.get(name);
  if (turns === undefined) {
    try {
      const trial = hold(element, name, ...ends);
      trial.currentTime = TURN / 4;
      const shown = getComputedStyle(element).getPropertyValue(name);
      trial.cancel();
      turns = Math.abs(parseFloat(shown) - (from + (to - from) / 4)) < 1e-2;
    } catch {
      turns = false;
    }
    turning.set(name, turns);
  }
  if (!turns)
    return (value) => element.style.setProperty(name, `${value}${unit}`);

  const own = dials.get(element) ?? new Map<string, Animation>();
  dials.set(element, own);
  const dial = own.get(name) ?? hold(element, name, ...ends);
  own.set(name, dial);
  return (value) => {
    dial.currentTime = ((Number(value) - from) / (to - from)) * TURN;
  };
}
