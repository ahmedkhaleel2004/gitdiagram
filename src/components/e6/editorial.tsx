import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import styles from "./editorial.module.css";

/** The class names of the reading pages, for pieces these don't cover. */
export const editorial = styles;

/**
 * A reading page: the lit slab with one column of text in it. "wide" is for
 * lists and data pages that need more room than a paragraph does.
 */
export function Editorial({
  children,
  width = "text",
}: {
  children: ReactNode;
  width?: "text" | "wide";
}) {
  return (
    <main className={styles.stage}>
      <div className={`e6-slab ${styles.slab}`}>
        <div className={`${styles.column} ${styles.prose}`} data-width={width}>
          {children}
        </div>
      </div>
    </main>
  );
}

/** The engraved label above a title, with its LED lit. */
function EditorialKicker({ children }: { children: ReactNode }) {
  return (
    <div className={`e6-kicker ${styles.kicker}`}>
      <span className="e6-led" data-on="true" aria-hidden="true" />
      {children}
    </div>
  );
}

/**
 * The top of a reading page. No wrapper element: the title, date line and
 * lede stay direct children of the page's article (tests and readers rely on
 * that order).
 */
export function EditorialHead({
  kicker,
  title,
  meta,
  lede,
  children,
}: {
  kicker?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  lede?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      {kicker && <EditorialKicker>{kicker}</EditorialKicker>}
      <h1 className={`e6-display ${styles.title}`}>{title}</h1>
      {meta && <p className={styles.meta}>{meta}</p>}
      {lede && <p className={styles.lede}>{lede}</p>}
      {children}
    </>
  );
}

/** A headed section under an engraved rule. */
export function EditorialSection({
  id,
  heading,
  children,
}: {
  id?: string;
  heading: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={id ? `${id}-title` : undefined}
      className={styles.section}
    >
      <h2 id={id ? `${id}-title` : undefined}>{heading}</h2>
      {children}
    </section>
  );
}

/** A list of links to other pages, as raised tiles. */
export function RelatedLinks({
  label,
  title,
  links,
}: {
  label: string;
  title: string;
  links: { href: string; text: string }[];
}) {
  return (
    <nav aria-label={label} className={styles.related}>
      <h2 className={styles.relatedTitle}>{title}</h2>
      <ul className={styles.tiles}>
        {links.map((link) => (
          <li key={link.href}>
            <Link href={link.href} className={styles.tile}>
              {link.text}
              <ArrowRight className={styles.tileArrow} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * The page's closing line with one purple key into the product, such as
 * "Open a diagram". `href` is a page on the site.
 */
export function EditorialClosing({
  line,
  detail,
  href,
  label,
}: {
  line: ReactNode;
  detail?: ReactNode;
  href: string;
  label: string;
}) {
  return (
    <aside className={styles.closing}>
      <p>
        {line}
        {detail && <span>{detail}</span>}
      </p>
      <Link href={href} className={`e6-key ${styles.closingKey}`}>
        {label}
        <ArrowRight aria-hidden="true" />
      </Link>
    </aside>
  );
}
