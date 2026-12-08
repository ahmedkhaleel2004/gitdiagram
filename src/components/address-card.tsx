import type { ReactNode } from "react";
import Link from "next/link";

import MainCard from "~/components/main-card";

// Tailwind and the shared e6-* classes only: the 404 page uses this card,
// and a CSS module there would be preloaded on every page (every route can
// fall back to it). The form brings its own small stylesheet.

/**
 * The card for an address that is not a diagram (a 404, the example
 * /user/repo): what happened, the real repository field, and the way to
 * every public diagram. One width and one layout for both.
 */
export function AddressCard({
  kicker,
  title,
  children,
  hint = true,
}: {
  kicker: ReactNode;
  title: ReactNode;
  /** One or two short lines under the title. */
  children: ReactNode;
  /** The form's "change github to gitdiagram" tip (off where the lines
   *  above already show it). */
  hint?: boolean;
}) {
  return (
    // Desktop: centred in the room between the header (72px) and the
    // footer (73px), with an even margin above and below.
    <main className="grid grid-cols-[minmax(0,1fr)] justify-items-center px-3 pt-0.5 pb-6 md:min-h-[calc(100dvh-145px)] md:place-items-center md:px-6 md:py-8">
      <section className="e6-slab w-full max-w-[640px] min-w-0 rounded-[24px] px-5 pt-8 pb-7 md:rounded-[28px] md:px-12 md:pt-12 md:pb-10">
        <p className="e6-kicker inline-flex items-center gap-2.5">
          <span className="e6-led" data-on="true" aria-hidden="true" />
          {kicker}
        </p>
        <h1 className="e6-display mt-4 text-[34px] leading-[1.04] text-balance md:mt-5 md:text-[46px]">
          {title}
        </h1>
        <div className="text-e6-ink-2 mt-4 grid max-w-[500px] gap-2 text-base leading-[1.55] md:mt-5 md:text-[17px]">
          {children}
        </div>
        <div className="mt-7 border-t border-[rgba(var(--e6-shade),0.09)] pt-6 shadow-[inset_0_1px_0_var(--e6-lip-soft)] md:mt-9 md:pt-8 dark:border-white/[0.07] dark:shadow-[inset_0_1px_0_rgba(0,0,0,0.35)]">
          <MainCard sponsor={false} hint={hint} />
        </div>
        <p className="text-e6-muted mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-[14px] md:mt-8">
          <Link href="/" className="e6-link">
            <span aria-hidden="true">← </span>Back to home
          </Link>
          <Link href="/browse" className="e6-link">
            Browse every public diagram
          </Link>
        </p>
      </section>
    </main>
  );
}

/** A path or address, set in mono and kept whole where it can be. */
export function Mono({ children }: { children: ReactNode }) {
  return (
    <span className="text-e6-ink font-mono text-[0.84em] tracking-[-0.01em] [overflow-wrap:anywhere]">
      {children}
    </span>
  );
}
