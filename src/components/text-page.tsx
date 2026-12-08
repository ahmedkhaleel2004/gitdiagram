import { ChevronDown } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { CopyCode } from "~/components/e6/copy-code";
import {
  Editorial,
  EditorialHead,
  EditorialSection,
  editorial,
} from "~/components/e6/editorial";

/** A paragraph, or a command shown as a code sample with a Copy key. */
type TextPageBlock = string | { caption: string; code: string };

export interface TextPageSection {
  heading: string;
  body: TextPageBlock[];
}

/** The section's anchor: its heading in lowercase words. */
export function sectionId(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "");
}

// Emails, and addresses on gitdiagram.com or github.com, written out in the
// text. A trailing full stop or bracket belongs to the sentence.
const LINKABLE =
  /[\w.+-]+@[\w-]+\.[a-z]{2,}|(?:https?:\/\/)?(?:gitdiagram\.com|github\.com)(?:\/[\w\-./#?=&%]*[\w\-/#=&%])?/gu;
// Endpoints for MCP clients, not pages: shown as code, not linked.
const ENDPOINTS = new Set(["gitdiagram.com/mcp"]);

function linkFor(text: string, key: number): ReactNode {
  if (text.includes("@")) {
    return (
      <a key={key} href={`mailto:${text}`} className="e6-link">
        {text}
      </a>
    );
  }
  const bare = text.replace(/^https?:\/\//u, "");
  if (ENDPOINTS.has(bare)) return <code key={key}>{text}</code>;
  if (bare.startsWith("gitdiagram.com")) {
    const path = bare.slice("gitdiagram.com".length) || "/";
    return (
      <Link key={key} href={path} className="e6-link">
        {text}
      </Link>
    );
  }
  return (
    <a
      key={key}
      href={`https://${bare}`}
      className="e6-link"
      target="_blank"
      rel="noopener noreferrer"
    >
      {text}
    </a>
  );
}

/** A paragraph with its emails and addresses made into links. */
export function linkified(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(LINKABLE)) {
    const index = match.index;
    if (index > last) parts.push(text.slice(last, index));
    parts.push(linkFor(match[0], index));
    last = index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** The sections, as links: numbered, two columns on wider screens. */
function ContentsList({ sections }: { sections: TextPageSection[] }) {
  return (
    <ol>
      {sections.map((section) => (
        <li key={section.heading}>
          <a href={`#${sectionId(section.heading)}`}>{section.heading}</a>
        </li>
      ))}
    </ol>
  );
}

/**
 * A plain page of headed paragraphs: about, support, the privacy policy and
 * the terms. `contents` adds a list of links to its sections under the
 * title, for the long ones (folded into "Jump to a section" on a phone);
 * `closing` is what the page ends on, such as a way into the product.
 */
export function TextPage({
  kicker,
  title,
  updated,
  sections,
  contents = false,
  closing,
}: {
  kicker?: string;
  title: string;
  updated: string;
  sections: TextPageSection[];
  contents?: boolean;
  closing?: ReactNode;
}) {
  return (
    <Editorial>
      <EditorialHead
        kicker={kicker}
        title={title}
        meta={`Last updated ${updated}`}
      >
        {contents && (
          <>
            <nav
              aria-label="On this page"
              className={`${editorial.contents} ${editorial.contentsWide}`}
            >
              <p className="e6-kicker">On this page</p>
              <ContentsList sections={sections} />
            </nav>
            <details
              className={`${editorial.contents} ${editorial.contentsFolded}`}
            >
              <summary>
                Jump to a section
                <ChevronDown aria-hidden="true" />
              </summary>
              <ContentsList sections={sections} />
            </details>
          </>
        )}
      </EditorialHead>
      {sections.map((section) => (
        <EditorialSection
          key={section.heading}
          id={sectionId(section.heading)}
          heading={section.heading}
        >
          {section.body.map((block) =>
            typeof block === "string" ? (
              <p key={block}>{linkified(block)}</p>
            ) : (
              <CopyCode
                key={block.code}
                caption={block.caption}
                text={block.code}
              />
            ),
          )}
        </EditorialSection>
      ))}
      {closing}
    </Editorial>
  );
}
