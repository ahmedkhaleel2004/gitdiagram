"use client";

import { lazy, Suspense, useEffect, useState } from "react";

import { BrandMark } from "~/components/e6/brand-mark";
import {
  DEFAULT_LOGO,
  LOGO_LOCKUPS,
  LOGO_SCRIPT,
} from "~/features/brand/logo-lockups";

import styles from "./logo-lockup.module.css";
import { logoTrialAllowed, useLogo } from "./logo-store";

// Trial logos and their switcher load only when a lockup is on trial, so
// visitors get today's logo and nothing more.
const variants = () =>
  import("./logo-variant").catch((error: unknown) => {
    console.error("The trial logo did not load", error);
    return {
      LogoVariant: ({ markClassName }: { markClassName?: string }) => (
        <>
          <BrandMark className={markClassName} />
          GitDiagram
        </>
      ),
      VariantMark: BrandMark,
    };
  });
const LogoVariant = lazy(() =>
  variants().then((module) => ({ default: module.LogoVariant })),
);
const VariantMark = lazy(() =>
  variants().then((module) => ({ default: module.VariantMark })),
);
const LogoSwitcher = lazy(() =>
  import("./logo-switcher").then((module) => ({
    default: module.LogoSwitcher,
  })),
);

/**
 * The header's logo: today's mark and name, or the lockup on trial. While a
 * trial one loads, today's is held back (not flashed). The inline script marks
 * <html> with the pick before the header is parsed.
 */
export function LogoLockup({ markClassName }: { markClassName?: string }) {
  const logo = useLogo();
  const today = (
    <span className={styles.slot}>
      <BrandMark className={markClassName} />
      GitDiagram
    </span>
  );
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: LOGO_SCRIPT }} />
      {logo === DEFAULT_LOGO ? (
        today
      ) : (
        <Suspense fallback={today}>
          <span className={styles.slot} data-drawn="">
            <LogoVariant id={logo} markClassName={markClassName} />
          </span>
        </Suspense>
      )}
    </>
  );
}

/** The footer's mark, following the lockup on trial. */
export function LogoMark({ className }: { className?: string }) {
  const logo = useLogo();
  const today = <BrandMark className={className} />;
  const markId = LOGO_LOCKUPS.find(({ id }) => id === logo)?.mark;
  if (logo === DEFAULT_LOGO || !markId) return today;
  return (
    <Suspense fallback={today}>
      <VariantMark markId={markId} className={className} />
    </Suspense>
  );
}

/** The corner pill for trying lockups: preview hosts, or `?logo=` this visit. */
export function LogoTrial() {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => setAllowed(logoTrialAllowed()), []);
  if (!allowed) return null;
  return (
    <Suspense fallback={null}>
      <LogoSwitcher />
    </Suspense>
  );
}
