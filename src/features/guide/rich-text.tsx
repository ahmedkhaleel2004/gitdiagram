import Link from "next/link";
import type { ReactNode } from "react";
import { editorial } from "~/components/e6/editorial";

// Guide and comparison text with its two inline marks: [label](href) links
// and `code`. Links starting with "/" are this site's pages.

const linkClass = "e6-link";
const codeClass = editorial.code;

/** Code that may wrap only after a slash ("gitdiagram.com/{owner}/" then
 *  "{repo}.md"), never mid-name or before the punctuation that follows. */
function breakable(code: string): ReactNode {
  if (!code.includes("/") || code.length < 16) return code;
  // Never inside "https://": the address's first break is after its host.
  const parts = code.split(/(?<=[^:/]\/)(?!\/)/u);
  return parts.flatMap((part, index) =>
    index ? [<wbr key={index} />, part] : [part],
  );
}

export function richText(text: string): ReactNode[] {
  return Array.from(
    text.matchAll(/\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|[^[`]+|[[`]/g),
    (match) => {
      const [part, label, href, code] = match;
      if (label && href) {
        // Site pages navigate in the app; files (.md, .txt) load as
        // documents. Not any dot: /vercel/next.js is a page.
        return href.startsWith("/") && !/\.(?:md|txt)$/.test(href) ? (
          <Link key={match.index} href={href} className={linkClass}>
            {label}
          </Link>
        ) : (
          <a
            key={match.index}
            href={href}
            {...(href.startsWith("/")
              ? {}
              : { target: "_blank", rel: "noopener noreferrer" })}
            className={linkClass}
          >
            {label}
          </a>
        );
      }
      if (code) {
        return (
          <code key={match.index} className={codeClass}>
            {breakable(code)}
          </code>
        );
      }
      return part;
    },
  );
}
