import type { ReactNode } from "react";
import type { OutlineBlock } from "./explanation-outline";

// A small, safe Markdown subset: no HTML, remote assets or syntax highlighter.
// Source offsets identify append-only text without remounting on each token.
// Shared by the live notes (client) and the repository readout (server).
export function inlineText(text: string): ReactNode[] {
  return Array.from(
    text.matchAll(/`[^`]+`|\*\*[^*]+\*\*|[^`*]+|[`*]/g),
    (match) => {
      const part = match[0];
      if (part.startsWith("`") && part.endsWith("`")) {
        return <code key={match.index}>{part.slice(1, -1)}</code>;
      }
      if (part.startsWith("**") && part.endsWith("**")) {
        return (
          <strong key={match.index}>{inlineText(part.slice(2, -2))}</strong>
        );
      }
      return part;
    },
  );
}

/** Class names for each kind of block, from the page that shows them. */
export interface ProseClasses {
  heading?: string;
  subheading?: string;
  list?: string;
  rows?: string;
  rowName?: string;
  rowPath?: string;
  rowText?: string;
  ends?: string;
  /** Given with `collapseFrom`: blocks a phone hides until asked. */
  more?: string;
}

/**
 * The outline's blocks as elements. `headingLevel` is the level of a section
 * heading (group labels sit one below). Blocks from `collapseFrom` on carry
 * `classes.more`.
 */
export function ProseBlocks({
  blocks,
  classes = {},
  headingLevel = 3,
  collapseFrom = null,
}: {
  blocks: OutlineBlock[];
  classes?: ProseClasses;
  headingLevel?: 3 | 4;
  collapseFrom?: number | null;
}): ReactNode {
  const Heading = `h${headingLevel}` as "h3" | "h4";
  const Subheading = `h${headingLevel + 1}` as "h4" | "h5";
  return blocks.map((block, index) => {
    const more =
      collapseFrom !== null && index >= collapseFrom ? classes.more : undefined;
    const join = (...names: (string | undefined)[]) =>
      names.filter(Boolean).join(" ") || undefined;
    switch (block.kind) {
      case "heading":
        return (
          <Heading key={block.key} className={join(classes.heading, more)}>
            {inlineText(block.text)}
          </Heading>
        );
      case "subheading":
        return (
          <Subheading
            key={block.key}
            className={join(classes.subheading, more)}
          >
            {inlineText(block.text)}
          </Subheading>
        );
      case "paragraph":
        return (
          <p key={block.key} className={more}>
            {inlineText(block.text)}
          </p>
        );
      case "list": {
        const List = block.ordered ? "ol" : "ul";
        return (
          <List key={block.key} className={join(classes.list, more)}>
            {block.items.map((item, index) => (
              <li key={index}>{inlineText(item)}</li>
            ))}
          </List>
        );
      }
      case "components":
        return (
          <ul key={block.key} className={join(classes.rows, more)}>
            {block.rows.map((row, index) => (
              <li key={index}>
                <span className={classes.rowName}>{row.name}</span>
                <span className={classes.rowPath} data-external={!row.path}>
                  {row.path ?? row.external}
                </span>
                {row.text && (
                  <span className={classes.rowText}>
                    {inlineText(row.text)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        );
      case "relations":
        return (
          <ul key={block.key} className={join(classes.rows, more)}>
            {block.rows.map((row, index) => (
              <li key={index}>
                <span className={classes.ends}>
                  <span className={classes.rowName}>{row.from}</span>
                  <span aria-label="to"> → </span>
                  <span className={classes.rowName}>{row.to}</span>
                </span>
                {row.text && (
                  <span className={classes.rowText}>
                    {inlineText(row.text)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        );
    }
  });
}
