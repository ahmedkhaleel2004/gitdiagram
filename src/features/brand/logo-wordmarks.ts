/**
 * The name's typefaces on trial. Archivo and Martian Mono are the site's own
 * fonts (already loaded); every other face is a static cut subset to the
 * name's letters in public/fonts/logo/ and fetched only when its lockup is
 * chosen.
 */
export interface Wordmark {
  id: string;
  name: string;
  /** A file in public/fonts/logo/ (without .woff2), or the site's fonts. */
  font: string | "archivo" | "martian";
  weight: number;
  /** Width axis, for the site's variable fonts. */
  wdth?: number;
  /** Tracking, in em. */
  tracking: number;
  text: "GitDiagram" | "gitdiagram" | "GITDIAGRAM";
  /** Size against the header's, so each face reads at the same height. */
  size: number;
  /** Which half wears the purple, if either. */
  tone?: "git" | "diagram";
}

export const WORDMARKS = [
  {
    id: "archivo",
    name: "Archivo, today's",
    font: "archivo",
    weight: 650,
    wdth: 112,
    tracking: -0.01,
    text: "GitDiagram",
    size: 1,
  },
  {
    id: "archivo-wide",
    name: "Archivo Expanded",
    font: "archivo",
    weight: 720,
    wdth: 125,
    tracking: -0.02,
    text: "GitDiagram",
    size: 0.95,
  },
  {
    id: "archivo-black",
    name: "Archivo Black",
    font: "archivo",
    weight: 860,
    wdth: 112,
    tracking: -0.025,
    text: "GitDiagram",
    size: 1,
  },
  {
    id: "archivo-plain",
    name: "Archivo Regular width",
    font: "archivo",
    weight: 580,
    wdth: 100,
    tracking: -0.01,
    text: "GitDiagram",
    size: 1.05,
  },
  {
    id: "archivo-narrow",
    name: "Archivo Narrow",
    font: "archivo",
    weight: 720,
    wdth: 84,
    tracking: 0,
    text: "GitDiagram",
    size: 1.1,
  },
  {
    id: "archivo-lower",
    name: "Archivo lowercase",
    font: "archivo",
    weight: 720,
    wdth: 118,
    tracking: -0.03,
    text: "gitdiagram",
    size: 1.06,
  },
  {
    id: "archivo-caps",
    name: "Archivo capitals",
    font: "archivo",
    weight: 700,
    wdth: 125,
    tracking: 0.05,
    text: "GITDIAGRAM",
    size: 0.8,
  },
  {
    id: "archivo-diagram",
    name: "Archivo, Diagram in purple",
    font: "archivo",
    weight: 650,
    wdth: 112,
    tracking: -0.01,
    text: "GitDiagram",
    size: 1,
    tone: "diagram",
  },
  {
    id: "archivo-git",
    name: "Archivo, Git in purple",
    font: "archivo",
    weight: 650,
    wdth: 112,
    tracking: -0.01,
    text: "GitDiagram",
    size: 1,
    tone: "git",
  },
  {
    id: "bricolage",
    name: "Bricolage Grotesque",
    font: "bricolage",
    weight: 700,
    tracking: -0.025,
    text: "GitDiagram",
    size: 1.1,
  },
  {
    id: "bricolage-narrow",
    name: "Bricolage Condensed",
    font: "bricolage-narrow",
    weight: 800,
    tracking: -0.01,
    text: "GitDiagram",
    size: 1.16,
  },
  {
    id: "unbounded",
    name: "Unbounded",
    font: "unbounded",
    weight: 600,
    tracking: -0.02,
    text: "GitDiagram",
    size: 0.86,
  },
  {
    id: "syne",
    name: "Syne",
    font: "syne",
    weight: 700,
    tracking: -0.01,
    text: "GitDiagram",
    size: 1.02,
  },
  {
    id: "instrument",
    name: "Instrument Sans",
    font: "instrument",
    weight: 650,
    tracking: -0.02,
    text: "GitDiagram",
    size: 1.08,
  },
  {
    id: "schibsted",
    name: "Schibsted Grotesk",
    font: "schibsted",
    weight: 750,
    tracking: -0.025,
    text: "GitDiagram",
    size: 1.06,
  },
  {
    id: "funnel",
    name: "Funnel Display",
    font: "funnel",
    weight: 700,
    tracking: -0.02,
    text: "GitDiagram",
    size: 1.1,
  },
  {
    id: "sora",
    name: "Sora",
    font: "sora",
    weight: 650,
    tracking: -0.025,
    text: "GitDiagram",
    size: 1,
  },
  {
    id: "hanken",
    name: "Hanken Grotesk",
    font: "hanken",
    weight: 760,
    tracking: -0.025,
    text: "GitDiagram",
    size: 1.08,
  },
  {
    id: "familjen",
    name: "Familjen Grotesk",
    font: "familjen",
    weight: 700,
    tracking: -0.01,
    text: "GitDiagram",
    size: 1.1,
  },
  {
    id: "mono",
    name: "Martian Mono",
    font: "martian",
    weight: 600,
    wdth: 100,
    tracking: -0.03,
    text: "gitdiagram",
    size: 0.9,
  },
] as const satisfies readonly Wordmark[];
