import Link from "next/link";

import { IntentLink } from "~/components/intent-link";
import { BrandMark } from "~/components/e6/brand-mark";
import { cn } from "~/lib/utils";

import styles from "./footer.module.css";

const LINKS = [
  ["/about", "About"],
  ["/support", "Support"],
  ["/privacy", "Privacy"],
  ["/terms", "Terms"],
] as const;

export function Footer() {
  return (
    <footer className={styles.footer}>
      <span className={styles.made}>
        <BrandMark className={styles.mark} />
        Made by{" "}
        <Link
          href="https://ahmedkhaleel.com"
          target="_blank"
          rel="noopener noreferrer"
          className="e6-link"
        >
          Ahmed Khaleel
        </Link>
        {/* Sponsors find the slots from here: beside the maker, not in the
            list of small print. */}
        <IntentLink
          href="/advertise"
          className={cn("e6-key-quiet", styles.advertise)}
        >
          Advertise here
          <span aria-hidden="true" className={styles.advertiseArrow}>
            →
          </span>
        </IntentLink>
      </span>
      <nav className={styles.links} aria-label="Footer">
        {LINKS.map(([href, label]) => (
          <IntentLink key={href} href={href}>
            {label}
          </IntentLink>
        ))}
      </nav>
    </footer>
  );
}
