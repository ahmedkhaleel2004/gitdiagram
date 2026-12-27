import "server-only";

/*
 * The pictures' fonts have no emoji: next/og fetches each one's drawing from
 * a public CDN while it draws, and a fetch that fails takes the whole picture
 * with it. A part's name comes from a repository, so any diagram can hold one.
 */

const TAIL = "[\\uFE0F\\u{1F3FB}-\\u{1F3FF}]*";
/** An emoji with its joiners, and one space after it. */
const EMOJI = new RegExp(
  `(?![©®™])(?:\\p{Extended_Pictographic}|\\p{Regional_Indicator}{2}|[#*0-9]\\uFE0F?\\u20E3)${TAIL}(?:\\u200D\\p{Extended_Pictographic}${TAIL})*\\s?`,
  "gu",
);

/** Longer than a slow fetch, well inside a request's time. */
const EMOJI_WAIT_MS = 5_000;

function textWithoutEmoji(text: string): string {
  const left = text.replace(EMOJI, "");
  // A name that was nothing but emoji still marks its place.
  return left === text ? text : left.trim() || "·";
}

/** A copy of plain data with the emoji taken out of every text. */
export function withoutEmoji<T>(value: T): T {
  if (typeof value === "string") return textWithoutEmoji(value) as T;
  if (Array.isArray(value)) return value.map(withoutEmoji) as T;
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, withoutEmoji(inner)]),
    ) as T;
  return value;
}

async function drawnInTime(drawing: Promise<Buffer>): Promise<Buffer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Its emoji took too long to fetch.")),
      EMOJI_WAIT_MS,
    );
  });
  try {
    return await Promise.race([drawing, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Draws a picture to its last byte. One whose emoji can't be had is drawn
 * without them, and says so: `whole` is false, for a caller that would keep it.
 */
export async function drawPictureOf<T>(
  data: T,
  draw: (data: T) => Promise<Response>,
  repository: string,
): Promise<{ png: Buffer; whole: boolean }> {
  // Satori and resvg run while the body is read: a failure shows here.
  const drawn = async (of: T) =>
    Buffer.from(await (await draw(of)).arrayBuffer());
  const text = JSON.stringify(data);
  if (text.search(EMOJI) < 0) return { png: await drawn(data), whole: true };
  try {
    return { png: await drawnInTime(drawn(data)), whole: true };
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "og.emoji_left_out",
        repo: repository,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return { png: await drawn(withoutEmoji(data)), whole: false };
  }
}
