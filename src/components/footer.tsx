import Link from "next/link";

import { BrandMark } from "~/components/e6/brand-mark";

import styles from "./footer.module.css";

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
      </span>
      <Link href="/advertise" className="e6-link">
        Advertise
      </Link>
    </footer>
  );
}
