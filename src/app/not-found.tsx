import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Page not found",
};

// Tailwind and the shared e6-* classes only: a CSS module here would be
// preloaded on every page, since every route can fall back to this one.
const part =
  "e6-key-quiet pointer-events-none h-8 cursor-default rounded-[9px] px-2.5 text-e6-ink sm:h-[34px] sm:px-3";

/**
 * Shown for addresses that match no page, most often `/owner` without a
 * repository (a GitHub profile link with the domain swapped).
 */
export default function NotFound() {
  return (
    <main className="px-2.5 pt-0.5 pb-4 md:px-6 md:pt-1 md:pb-8">
      <div className="e6-slab grid min-h-[max(520px,calc(100svh-154px))] place-items-center rounded-[26px] px-5 py-12 md:min-h-[max(560px,calc(100dvh-188px))] md:rounded-[30px] md:px-10 md:py-[72px]">
        <div className="flex max-w-[560px] flex-col items-center text-center">
          <p className="e6-kicker mb-[22px] inline-flex items-center gap-2.5">
            <span className="e6-led" aria-hidden="true" />
            404 · nothing here
          </p>
          <h1 className="e6-display text-[36px] leading-[1.02] text-balance md:text-[52px]">
            This page does not exist
          </h1>
          <p className="text-e6-ink-2 mt-5 max-w-[440px] text-base leading-[1.55] text-pretty md:text-[17px]">
            A diagram lives at gitdiagram.com/owner/repo, the same path as the
            repository on GitHub.
          </p>
          {/* That address, milled into the slab: where a diagram lives. */}
          <div
            className="e6-well mt-[30px] h-[50px] gap-1.5 pr-2 pl-3.5 font-mono text-[12.5px] tracking-[-0.01em] whitespace-nowrap sm:h-14 sm:pr-2.5 sm:pl-[18px] sm:text-sm"
            aria-hidden="true"
          >
            <span className="text-e6-muted">gitdiagram.com</span>
            <span className="text-e6-faint">/</span>
            <span className={part}>owner</span>
            <span className="text-e6-faint">/</span>
            <span className={part}>repo</span>
          </div>
          <div className="mt-[34px] flex w-full flex-col justify-center gap-3 sm:w-auto sm:flex-row">
            <Link href="/" className="e6-key min-h-12 px-[22px] text-[15.5px]">
              Make a diagram
            </Link>
            <Link
              href="/browse"
              className="e6-key-quiet min-h-12 px-[22px] text-[15.5px]"
            >
              Browse diagrams
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
