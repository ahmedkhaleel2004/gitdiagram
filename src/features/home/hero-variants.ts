/**
 * The home hero's layouts on trial, picked with `?hero=<id>` (and the
 * switcher pill that shows on preview hosts or with the parameter). The
 * default (`DEFAULT_HERO`, drawn when <html> has no hero attribute) is what every visitor gets.
 */
export const HERO_VARIANTS = [
  {
    id: "framed",
    name: "Framed",
    note: "Now: the example in its own framed window",
  },
  {
    id: "open",
    name: "Open slab",
    note: "No frame: carved into the slab, running off its edge",
  },
  {
    id: "marks",
    name: "Crop marks",
    note: "Four engraved corners instead of a frame",
  },
  {
    id: "closeup",
    name: "Close-up",
    note: "Larger keys, cropped close, fading at the edges",
  },
  {
    id: "tabs",
    name: "Tabs",
    note: "The frame's top row is the three examples",
  },
  {
    id: "centred",
    name: "Centred",
    note: "No diagram: one centred column, a one-line title",
  },
  {
    id: "panel",
    name: "Panel",
    note: "No diagram: the old layout, the form on its own slab",
  },
] as const;

export type HeroVariantId = (typeof HERO_VARIANTS)[number]["id"];

export const DEFAULT_HERO: HeroVariantId = "open";

/** The layouts without the example diagram. */
export const PLAIN_HEROES: ReadonlySet<HeroVariantId> = new Set([
  "centred",
  "panel",
]);

/** The attribute on <html> the hero's styles key off. */
export const HERO_ATTRIBUTE = "data-home-hero";

export function isHeroVariant(value: unknown): value is HeroVariantId {
  return HERO_VARIANTS.some(({ id }) => id === value);
}

/**
 * Run inline before the hero is parsed, so a `?hero=` layout is styled
 * from the first paint instead of switching over after hydration.
 */
export const HERO_VARIANT_SCRIPT = `try{var v=new URLSearchParams(location.search).get("hero");if(${JSON.stringify(
  HERO_VARIANTS.map(({ id }) => id).filter((id) => id !== DEFAULT_HERO),
)}.indexOf(v)>=0)document.documentElement.setAttribute(${JSON.stringify(
  HERO_ATTRIBUTE,
)},v)}catch(e){}`;
