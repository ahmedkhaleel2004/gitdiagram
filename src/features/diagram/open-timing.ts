// How long a visitor who opens a repository's page waits for its new diagram:
// from asking for the page to the first thing on it that says something about
// the repository, and to the picture. Reported with `diagram_generated`, whose
// own `duration_ms` starts when the run does and ends when it is saved.

type Moment = "content" | "picture";

/** What `diagram_generated` carries; null when it cannot be told. */
export interface OpenTimings {
  [name: string]: number | null;
  /** The run was asked for. */
  asked_ms: number | null;
  first_content_ms: number | null;
  picture_ms: number | null;
}
const UNKNOWN: OpenTimings = {
  asked_ms: null,
  first_content_ms: null,
  picture_ms: null,
};
// A picture that takes longer than this to draw after its run is reported
// without its time rather than not at all.
const PICTURE_WAIT_MS = 5_000;

const seen = new Map<Moment, number>();
let onPicture: (() => void) | null = null;
// Out of sight a page neither paints nor is waited for.
let wasHidden =
  typeof document !== "undefined" && document.visibilityState === "hidden";
if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && !seen.has("picture"))
      wasHidden = true;
  });

/** Chrome's, for a page it prepared ahead; not in TypeScript's types yet. */
type Navigation = PerformanceNavigationTiming & { activationStart?: number };

function askedForPage(): Navigation | null {
  const [entry] = performance.getEntriesByType("navigation");
  return (entry as Navigation | undefined) ?? null;
}

/** Notes that something is in the page; the time is the frame that shows it. */
export function noteOnScreen(moment: Moment): void {
  if (seen.has(moment)) return;
  requestAnimationFrame(() =>
    // After that frame's paint.
    setTimeout(() => {
      if (seen.has(moment)) return;
      seen.set(moment, performance.now());
      if (moment === "picture") onPicture?.();
    }),
  );
}

/**
 * Hands `report` the timings of the run the page opened with: at once when they
 * are known or can never be, else as soon as the picture is on screen (or the
 * visitor leaves). Only a page opened on `repository` itself has them: from
 * another page of the site there is no moment it was asked for.
 */
export function withOpenTimings(
  { repository, startedAt }: { repository: string; startedAt: number },
  report: (timings: OpenTimings) => void,
): void {
  const navigation = askedForPage();
  if (
    !navigation?.name ||
    wasHidden ||
    new URL(navigation.name).pathname.replace(/\/$/, "").toLowerCase() !==
      `/${repository.toLowerCase()}`
  )
    return report(UNKNOWN);
  // A page the browser prepared ahead was asked for when it was shown.
  const origin = navigation.activationStart ?? 0;
  const since = (at: number | undefined) =>
    at === undefined ? null : Math.max(0, Math.round(at - origin));
  let reported = false;
  const send = () => {
    if (reported) return;
    reported = true;
    onPicture = null;
    window.removeEventListener("pagehide", send, true);
    report(
      wasHidden
        ? UNKNOWN
        : {
            asked_ms: since(startedAt - performance.timeOrigin),
            first_content_ms: since(seen.get("content") ?? seen.get("picture")),
            picture_ms: since(seen.get("picture")),
          },
    );
  };
  if (seen.has("picture")) return send();
  onPicture = send;
  // Ahead of PostHog's own listener, which sends what is waiting.
  window.addEventListener("pagehide", send, true);
  setTimeout(send, PICTURE_WAIT_MS);
}
