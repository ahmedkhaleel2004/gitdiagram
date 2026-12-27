"use client";

import { Mail } from "lucide-react";
import { useEffect, useState } from "react";
import styles from "./sponsor-page.module.css";

// The key rows (sponsor-page-content.tsx) that make the bar unnecessary while
// visible: the hero's first, then the booking section's.
const WATCHED = ["sponsor-hero-actions", "sponsor-offer-actions"];

/**
 * On a phone the page is long: once the hero's keys have scrolled away, a
 * small raised bar at the bottom keeps the price and "Email Ahmed" in reach.
 * It steps aside while either set of keys (the hero's or the booking
 * section's) is on screen, and above the phone layout it never shows.
 */
export function SponsorStickyBar({
  price,
  mailto,
}: {
  price: string;
  mailto: string;
}) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const targets = WATCHED.map((id) => document.getElementById(id)).filter(
      (element): element is HTMLElement => element !== null,
    );
    if (!targets.length || typeof IntersectionObserver === "undefined") return;
    const visible = new Map<Element, boolean>();
    // Above the hero's keys (the page just opened) counts as visible too.
    const above = new Map<Element, boolean>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        visible.set(entry.target, entry.isIntersecting);
        above.set(
          entry.target,
          !entry.isIntersecting && entry.boundingClientRect.top > 0,
        );
      }
      const [hero] = targets;
      const keysOnScreen = targets.some((target) => visible.get(target));
      const beforeHero = hero ? above.get(hero) === true : false;
      setShown(!keysOnScreen && !beforeHero);
    });
    for (const target of targets) observer.observe(target);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={styles.stickyBar} data-shown={shown || undefined}>
      <p>
        From <strong>{price}</strong>
        <span>30 days</span>
      </p>
      <a
        href={mailto}
        className={`e6-key ${styles.stickyKey}`}
        tabIndex={shown ? undefined : -1}
        aria-hidden={shown ? undefined : true}
      >
        <Mail aria-hidden="true" />
        Email Ahmed
      </a>
    </div>
  );
}
