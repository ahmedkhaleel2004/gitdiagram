/**
 * Logo lockups on trial: a mark from logo-marks.ts beside a wordmark from
 * logo-wordmarks.ts. Picked with `?logo=<id>` or the corner pill that shows
 * on preview hosts; the pick stays for the visit. The first is today's logo,
 * which every visitor gets until one is chosen.
 */
export const LOGO_LOCKUPS = [
  { id: "now", name: "Today", mark: "now", word: "archivo" },
  {
    id: "heavy",
    name: "Heavy block, black type",
    mark: "heavy",
    word: "archivo-black",
  },
  {
    id: "bold-soft",
    name: "Bold soft block",
    mark: "boldsoft",
    word: "archivo",
  },
  {
    id: "deep-wide",
    name: "Deeper purples, wide type",
    mark: "deep",
    word: "archivo-wide",
  },
  {
    id: "ink-purple",
    name: "Ink rim, Diagram in purple",
    mark: "rimmed",
    word: "archivo-diagram",
  },
  {
    id: "hard-git",
    name: "Hard light, Git in purple",
    mark: "contrast",
    word: "archivo-git",
  },
  {
    id: "lit-lower",
    name: "Lit inside, lowercase",
    mark: "lit",
    word: "archivo-lower",
  },
  {
    id: "edge-schibsted",
    name: "Lit edge, Schibsted",
    mark: "carved",
    word: "schibsted",
  },
  {
    id: "gloss-unbounded",
    name: "Gloss, Unbounded",
    mark: "gloss",
    word: "unbounded",
  },
  {
    id: "soft-funnel",
    name: "Soft corners, Funnel",
    mark: "soft",
    word: "funnel",
  },
  {
    id: "flat-bricolage",
    name: "Flat, Bricolage",
    mark: "flat",
    word: "bricolage",
  },
  { id: "key-sora", name: "On a key, Sora", mark: "key", word: "sora" },
  {
    id: "slab-instrument",
    name: "Slab, Instrument Sans",
    mark: "slab",
    word: "instrument",
  },
  {
    id: "deepcut-hanken",
    name: "Deep cut, Hanken",
    mark: "deepcut",
    word: "hanken",
  },
  {
    id: "tall-narrow",
    name: "Tall block, narrow type",
    mark: "tall",
    word: "archivo-narrow",
  },
  { id: "drawn-mono", name: "Drawn edges, mono", mark: "drawn", word: "mono" },
  {
    id: "stamp-caps",
    name: "One colour, capitals",
    mark: "stamp",
    word: "archivo-caps",
  },
] as const;

export type LogoId = (typeof LOGO_LOCKUPS)[number]["id"];

export const DEFAULT_LOGO: LogoId = "now";

/** The attribute on <html> naming the lockup on show (absent: today's). */
export const LOGO_ATTRIBUTE = "data-logo";

/** Where the pick is kept, and the flag that lets it show on the live site. */
export const LOGO_STORAGE_KEY = "gitdiagram:logo";
export const LOGO_OPT_IN_KEY = "gitdiagram:logo-trial";

export function isLogoId(value: unknown): value is LogoId {
  return LOGO_LOCKUPS.some(({ id }) => id === value);
}

// The live site's hosts (as isProductionSponsorHost has them): the inline
// script can't import, so they are spelled out here.
const LIVE_HOSTS = ["gitdiagram.com", "www.gitdiagram.com"];

/**
 * Run inline before the header is parsed: marks <html> with the lockup to
 * show, so the header can hold today's logo back instead of flashing it
 * before the pick draws. On the live site only after `?logo=` this visit.
 */
export const LOGO_SCRIPT = `try{${[
  `var q=new URLSearchParams(location.search).get("logo")`,
  `var ids=${JSON.stringify(LOGO_LOCKUPS.map(({ id }) => id))}`,
  `if(q!==null)sessionStorage.setItem(${JSON.stringify(LOGO_OPT_IN_KEY)},"1")`,
  `if(${JSON.stringify(LIVE_HOSTS)}.indexOf(location.hostname)<0||sessionStorage.getItem(${JSON.stringify(LOGO_OPT_IN_KEY)})){`,
  `if(ids.indexOf(q)>=0)localStorage.setItem(${JSON.stringify(LOGO_STORAGE_KEY)},q)`,
  `var v=localStorage.getItem(${JSON.stringify(LOGO_STORAGE_KEY)})`,
  `if(ids.indexOf(v)>=0&&v!==${JSON.stringify(DEFAULT_LOGO)})document.documentElement.setAttribute(${JSON.stringify(LOGO_ATTRIBUTE)},v)}`,
].join(";")}}catch(e){}`;
