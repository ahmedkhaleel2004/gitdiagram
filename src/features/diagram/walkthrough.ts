import { z } from "zod";

// The longer written explanation of a well-known public repository: what
// happens from its entry point to its result, what each main part does, the
// choices behind it and where to start reading. Written apart from the diagram
// (src/server/walkthrough/), by an operator's back-fill only. The repository
// page's readout and its Markdown twin show it; without one both stay as they
// are.

const place = z.object({
  /** The file, from the repository's root. */
  path: z.string().min(1),
  /** The function, type or setting in it that shows the claim. */
  name: z.string().min(1),
  /** Where that is, at the commit the walkthrough was written from. */
  line: z.number().int().positive(),
});
const claim = z.object({
  title: z.string().min(1),
  text: z.string().min(1),
  at: z.array(place).min(1),
});

export const storedWalkthrough = z.object({
  /** The code and prompt that wrote it (WALKTHROUGH_VERSION). */
  version: z.string(),
  /** The commit it was written from: links stay right when the code moves. */
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  writtenAt: z.string(),
  model: z.string(),
  opening: z.string().min(1),
  flowTitle: z.string().min(1),
  flow: z.array(claim).min(1),
  parts: z.array(claim).min(1),
  choices: z.array(claim),
  start: z.array(claim),
});

export type WalkthroughPlace = z.infer<typeof place>;
export type WalkthroughClaim = z.infer<typeof claim>;
export type Walkthrough = z.infer<typeof storedWalkthrough>;

export function placeHref(
  owner: string,
  repo: string,
  commit: string,
  { path, line }: WalkthroughPlace,
): string {
  const file = path.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${commit}/${file}#L${line}`;
}

/** The sections after the opening, in reading order, without the empty ones. */
export function walkthroughSections(walkthrough: Walkthrough) {
  return [
    {
      id: "flow",
      title: walkthrough.flowTitle,
      ordered: true,
      claims: walkthrough.flow,
    },
    {
      id: "parts",
      title: "What each part does",
      ordered: false,
      claims: walkthrough.parts,
    },
    {
      id: "choices",
      title: "Design choices",
      ordered: false,
      claims: walkthrough.choices,
    },
    {
      id: "start",
      title: "Where to start reading",
      ordered: true,
      claims: walkthrough.start,
    },
  ].filter(({ claims }) => claims.length > 0);
}
