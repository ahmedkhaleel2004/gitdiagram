"use client";

import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { cn } from "~/lib/utils";

import styles from "./repo-name.module.css";

/** The owner keeps at least this many letters (its "…" counted) before the name gives way. */
const OWNER_MIN_CHARS = 8;
/** Below this many letters for the name, the owner gives up more. */
const REPO_MIN_CHARS = 6;
/** The fewest letters an owner is ever cut to. */
const OWNER_FLOOR_CHARS = 3;

/** `text` in `chars` letters: whole, or cut with a "…" as its last letter. */
function cut(text: string, chars: number) {
  if (text.length <= chars) return text;
  return chars <= 1 ? "…" : `${text.slice(0, chars - 1)}…`;
}

/**
 * How an owner/name pair fits `width` in a monospaced face, where each part
 * has its own letter width: the whole pair when it fits; otherwise the owner
 * is cut first, down to `OWNER_MIN_CHARS`, then the name's tail; only a very
 * narrow space cuts the owner shorter. Every cut ends in "…" on a whole letter,
 * so the slash always follows the owner directly.
 */
export function fitRepoName(
  owner: string,
  repo: string,
  width: number,
  letter: { owner: number; slash: number; repo: number },
): { owner: string; repo: string } {
  const room = (ownerChars: number) =>
    width - ownerChars * letter.owner - letter.slash;
  if (room(owner.length) >= repo.length * letter.repo - 0.05)
    return { owner, repo };
  const ownerFloor = Math.min(owner.length, OWNER_MIN_CHARS);
  const ownerFits = Math.floor(
    (width - letter.slash - repo.length * letter.repo + 0.05) / letter.owner,
  );
  if (ownerFits >= ownerFloor) return { owner: cut(owner, ownerFits), repo };
  let ownerChars = ownerFloor;
  let repoChars = Math.floor((room(ownerChars) + 0.05) / letter.repo);
  // Very narrow: the owner gives up more so the name keeps a few letters.
  if (repoChars < REPO_MIN_CHARS && ownerChars > OWNER_FLOOR_CHARS) {
    const wanted = Math.min(repo.length, REPO_MIN_CHARS);
    const spare = Math.floor(
      (width - letter.slash - wanted * letter.repo + 0.05) / letter.owner,
    );
    ownerChars = Math.max(
      Math.min(owner.length, OWNER_FLOOR_CHARS),
      Math.min(ownerChars, spare),
    );
    repoChars = Math.floor((room(ownerChars) + 0.05) / letter.repo);
  }
  return {
    owner: cut(owner, ownerChars),
    repo: cut(repo, Math.max(1, repoChars)),
  };
}

/**
 * Letter widths measured so far, by the classes that set their face: every
 * row of a list shares them, so a list measures once, not once per row (each
 * probe forces a layout; a 25-row list did 75 of them on every render).
 * Emptied when a face finishes loading, which changes the widths.
 */
const letterWidths = new Map<string, number>();
let watchingFonts = false;

function cachedLetterWidth(like: HTMLElement) {
  if (
    !watchingFonts &&
    typeof document.fonts?.addEventListener === "function"
  ) {
    watchingFonts = true;
    document.fonts.addEventListener("loadingdone", () => letterWidths.clear());
  }
  const key = `${like.className}|${like.parentElement?.className ?? ""}|${document.fonts?.status ?? ""}`;
  let width = letterWidths.get(key);
  if (width === undefined) {
    width = letterWidth(like);
    if (width > 0) letterWidths.set(key, width);
  }
  return width;
}

/** The width of one letter of `like`'s face (a monospaced one). */
function letterWidth(like: HTMLElement) {
  const probe = document.createElement("span");
  probe.className = like.className;
  probe.textContent = "0".repeat(20);
  probe.style.cssText =
    "position:absolute;visibility:hidden;white-space:pre;max-width:none;min-width:0;flex:none;overflow:visible";
  like.parentElement?.append(probe);
  const width = probe.getBoundingClientRect().width / 20;
  probe.remove();
  return width;
}

/**
 * owner/repo on one line by one rule everywhere a repository is listed
 * (browse, videos, reels): the owner shortens first, never below eight
 * letters, then the name's tail; a cut always ends in "…" right against the
 * slash. The full name is the element's title. Until it has measured itself
 * (and where scripts never run), the same order comes from CSS alone.
 */
export function RepoName({
  owner,
  repo,
  className,
  ownerClassName,
  slashClassName,
  repoClassName,
  title = true,
  after,
}: {
  owner: string;
  repo: string;
  className?: string;
  ownerClassName?: string;
  slashClassName?: string;
  repoClassName?: string;
  /** Show the full name on hover (off where a parent already does). */
  title?: boolean;
  /** A small tag right after the name (it keeps its room; the name fits the rest). */
  after?: ReactNode;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<{ owner: string; repo: string } | null>(
    null,
  );

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const [ownerPart, slashPart, repoPart, afterPart] = Array.from(
      element.children,
    ) as Array<HTMLElement | undefined>;
    if (!ownerPart || !slashPart || !repoPart) return;
    let letter: { owner: number; slash: number; repo: number } | null = null;
    let fittedWidth = -1;
    const fit = (force = false) => {
      const boxWidth = element.clientWidth;
      if (!boxWidth) return;
      // The observer's first call repeats the fit just done.
      if (!force && boxWidth === fittedWidth && letter) return;
      fittedWidth = boxWidth;
      let width = boxWidth;
      if (afterPart)
        width -=
          afterPart.getBoundingClientRect().width +
          (Number.parseFloat(getComputedStyle(afterPart).marginLeft) || 0);
      letter ??= {
        owner: cachedLetterWidth(ownerPart),
        slash: cachedLetterWidth(slashPart),
        repo: cachedLetterWidth(repoPart),
      };
      const next = fitRepoName(owner, repo, width, letter);
      setShown((last) =>
        last?.owner === next.owner && last.repo === next.repo ? last : next,
      );
    };
    fit(true);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fit());
    observer.observe(element);
    // The names' own face changes every letter's width once it arrives.
    let live = true;
    void document.fonts?.ready.then(() => {
      if (!live) return;
      letter = null;
      fit(true);
    });
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [owner, repo]);

  return (
    <span
      ref={box}
      className={cn(styles.name, className)}
      data-repo-name
      data-fitted={shown ? "" : undefined}
      style={
        {
          "--owner-chars": Math.min(owner.length, OWNER_MIN_CHARS),
        } as CSSProperties
      }
      title={title ? `${owner}/${repo}` : undefined}
    >
      <span className={cn(styles.owner, ownerClassName)} data-owner>
        {shown?.owner ?? owner}
      </span>
      <span className={cn(styles.slash, slashClassName)}>/</span>
      <span className={cn(styles.repo, repoClassName)}>
        {shown?.repo ?? repo}
      </span>
      {after}
    </span>
  );
}
