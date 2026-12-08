import type { Metadata } from "next";
import Link from "next/link";

import MainCard from "~/components/main-card";

export const metadata: Metadata = {
  title: "Page not found",
};

// Tailwind and the shared e6-* classes only for this page's own layout: a
// CSS module here would be preloaded on every page, since every route can
// fall back to this one. (The form brings its own small stylesheet.)

/**
 * Shown for addresses that match no page, most often `/owner` without a
 * repository (a GitHub profile link with the domain swapped). It offers the
 * real repository field, so the next step is one paste away.
 */
export default function NotFound() {
  return (
    <main className="grid grid-cols-[minmax(0,1fr)] justify-items-center px-3 pt-0.5 pb-6 md:min-h-[calc(100dvh-180px)] md:place-items-center md:px-6 md:pt-1 md:pb-10">
      <section className="e6-slab w-full max-w-[640px] min-w-0 rounded-[24px] px-5 pt-8 pb-7 md:rounded-[28px] md:px-12 md:pt-12 md:pb-10">
        <p className="e6-kicker inline-flex items-center gap-2.5">
          <span className="e6-led" data-on="true" aria-hidden="true" />
          404 · Nothing here
        </p>
        <h1 className="e6-display mt-4 text-[34px] leading-[1.04] text-balance md:mt-5 md:text-[46px]">
          This page does not exist
        </h1>
        <p className="text-e6-ink-2 mt-4 max-w-[480px] text-base leading-[1.55] md:mt-5 md:text-[17px]">
          A diagram lives at the same path as its repository on GitHub:{" "}
          <span className="text-e6-ink font-mono text-[0.84em] tracking-[-0.01em] whitespace-nowrap">
            gitdiagram.com/owner/repo
          </span>
          . Paste one below.
        </p>
        <div className="mt-7 border-t border-[rgba(var(--e6-shade),0.09)] pt-6 shadow-[inset_0_1px_0_var(--e6-lip-soft)] md:mt-9 md:pt-8 dark:border-white/[0.07] dark:shadow-[inset_0_1px_0_rgba(0,0,0,0.35)]">
          <MainCard sponsor={false} />
        </div>
        <p className="mt-6 text-[14px] md:mt-8">
          <Link href="/browse" className="e6-link">
            Or browse every public diagram
          </Link>
        </p>
      </section>
    </main>
  );
}
