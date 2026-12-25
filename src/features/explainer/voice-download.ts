// A narration clip that can be played while it downloads. What has arrived is
// decoded from the file's first byte each time, never as a piece cut out of
// the middle: a decoder then gives exactly the samples it gives for the whole
// file, whatever its delay, header or resampler does, so a longer copy takes
// over from a shorter one without a seam.

/** Sound this far ahead of the clock is enough to start, or go on, with. */
export const ENOUGH_SECONDS = 3;
/** Less than this left ahead of the clock: decode whatever has arrived. */
export const LOW_SECONDS = 1.5;
/** Left off the end of an unfinished copy: the decoder's delay and header. */
const TAIL_SECONDS = 0.1;

/** How long a first answer may take. */
const FIRST_BYTE_MS = 60_000;
/** Offline before the first byte: keep trying this long, less than the player waits. */
const FIRST_GIVE_UP_MS = 15_000;
/** Once it has begun, a connection silent for this long is opened again. */
const SILENCE_MS = 10_000;
const RETRY_MS = 250;
const RETRY_MAX_MS = 4_000;
/** Give up after this long, and this many tries, without one new byte. */
const GIVE_UP_MS = 60_000;
const GIVE_UP_TRIES = 6;

const BITRATES_1 = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const BITRATES_2 = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160,
];
const SAMPLE_RATES = [44_100, 48_000, 32_000];

/**
 * Follows an MP3's frames as its bytes arrive: how much of it is whole
 * frames, and how many seconds they hold. Anything unexpected stops the count
 * there, and the clip then waits for its whole file.
 */
export class Mp3Frames {
  /** Bytes up to the end of the last whole frame. */
  end = 0;
  seconds = 0;
  private started = false;

  read(bytes: Uint8Array) {
    if (!this.started) {
      if (bytes.length < 10) return;
      this.started = true;
      // An ID3 tag: its size has seven bits to a byte, its footer is extra.
      if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33)
        this.end =
          10 +
          ((bytes[6]! << 21) |
            (bytes[7]! << 14) |
            (bytes[8]! << 7) |
            bytes[9]!) +
          (bytes[5]! & 0x10 ? 10 : 0);
    }
    while (this.end + 4 <= bytes.length) {
      const second = bytes[this.end + 1]!;
      const third = bytes[this.end + 2]!;
      const version = (second >> 3) & 3;
      const layer3 = ((second >> 1) & 3) === 1;
      if (bytes[this.end] !== 0xff || second >> 5 !== 7 || !layer3) return;
      const first = version === 3;
      const bitrate = (first ? BITRATES_1 : BITRATES_2)[third >> 4];
      const base = SAMPLE_RATES[(third >> 2) & 3];
      if (version === 1 || !bitrate || !base) return;
      const sampleRate = base / (first ? 1 : version === 2 ? 2 : 4);
      const samples = first ? 1152 : 576;
      const size =
        Math.floor((samples * 125 * bitrate) / sampleRate) + ((third >> 1) & 1);
      if (this.end + size > bytes.length) return;
      this.end += size;
      this.seconds += samples / sampleRate;
    }
  }
}

/** An answer that asking again will not change. */
class RefusedError extends Error {}

/**
 * One narration clip: downloaded as a stream, picked up where it broke, and
 * decoded early whenever the player needs sound it does not have yet.
 */
export class VoiceDownload {
  /** The clip so far, or all of it. */
  buffer: AudioBuffer | null = null;
  /** How much of `buffer` can be played; Infinity once it is the whole clip. */
  seconds = 0;
  /** The whole clip, decoded in one go. */
  readonly whole: Promise<AudioBuffer>;
  private bytes = new Uint8Array(256 * 1024);
  private length = 0;
  private frames = new Mp3Frames();
  private movedAt = performance.now();
  private decoding = false;
  /** Only the whole file will do now: it has arrived, or a part won't decode. */
  private wholeOnly = false;

  constructor(
    private readonly url: string,
    private readonly signal: AbortSignal,
    private readonly decode: (data: ArrayBuffer) => Promise<AudioBuffer>,
    /** Where in the clip the player is, or null while it needs no more. */
    private readonly position: () => number | null,
    /** More of the clip can be played. */
    private readonly onMore: () => void,
  ) {
    this.whole = this.finish();
  }

  /**
   * Decode what has arrived, if the player is short of sound or there is
   * twice as much as before. Each time starts over from the first byte, so
   * the steps grow with the clip and the work stays a few times one decode.
   */
  decodeSoon() {
    const position = this.position();
    if (this.decoding || this.wholeOnly || position === null) return;
    const { end, seconds } = this.frames;
    const short = this.seconds - position < LOW_SECONDS;
    const worthIt = short
      ? Math.max(position + ENOUGH_SECONDS, this.seconds * 1.1)
      : this.seconds * 2;
    if (seconds - TAIL_SECONDS < worthIt) return;
    this.decoding = true;
    this.decode(this.bytes.slice(0, end).buffer)
      .then(
        (buffer) => {
          // Still worth having while the whole file decodes, not after.
          if (this.seconds === Infinity) return;
          this.buffer = buffer;
          this.seconds = Math.min(seconds, buffer.duration) - TAIL_SECONDS;
          this.onMore();
        },
        (error: unknown) => {
          if (this.signal.aborted || this.wholeOnly) return;
          this.wholeOnly = true;
          console.warn(
            "[gitdiagram] Could not decode the start of the narration; waiting for all of it:",
            error,
          );
        },
      )
      .finally(() => {
        this.decoding = false;
        if (!this.signal.aborted) this.decodeSoon();
      });
  }

  private async finish(): Promise<AudioBuffer> {
    await this.download();
    this.wholeOnly = true;
    const data = this.bytes.slice(0, this.length).buffer;
    this.bytes = new Uint8Array(0);
    const buffer = await this.decode(data);
    this.signal.throwIfAborted();
    this.buffer = buffer;
    this.seconds = Infinity;
    this.onMore();
    return buffer;
  }

  /** Every byte of the file, going on from the last one after a break. */
  private async download() {
    let pause = RETRY_MS;
    let tries = 0;
    for (;;) {
      const had = this.length;
      try {
        return await this.request();
      } catch (error) {
        this.signal.throwIfAborted();
        if (this.length > had) {
          pause = RETRY_MS;
          tries = 0;
        }
        tries++;
        const still = performance.now() - this.movedAt;
        // Tries count too once it has begun, so a phone that slept through
        // the time does not come back to an error. Before that, only a lost
        // connection (a TypeError) is worth more than one more try.
        const stop = this.length
          ? tries >= GIVE_UP_TRIES && still > GIVE_UP_MS
          : still > (error instanceof TypeError ? FIRST_GIVE_UP_MS : 0) &&
            tries > 1;
        if (stop || error instanceof RefusedError) throw error;
      }
      this.decodeSoon();
      await new Promise((resolve) => setTimeout(resolve, pause));
      this.signal.throwIfAborted();
      pause = Math.min(pause * 2, RETRY_MAX_MS);
    }
  }

  private async request() {
    const had = this.length;
    // Not AbortSignal.any: Safari has it only from 17.4.
    const controller = new AbortController();
    const abort = () => controller.abort();
    this.signal.addEventListener("abort", abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const listen = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () =>
          controller.abort(
            new DOMException("The request timed out.", "TimeoutError"),
          ),
        this.length ? SILENCE_MS : FIRST_BYTE_MS,
      );
    };
    listen();
    try {
      // The first request is plain, so it takes up the page's preload.
      const response = await fetch(this.url, {
        signal: controller.signal,
        ...(had ? { headers: { Range: `bytes=${had}-` } } : {}),
      });
      // The break came after the last byte: there is nothing left to send.
      if (
        response.status === 416 &&
        response.headers.get("content-range") === `bytes */${had}`
      )
        return;
      if (!response.ok) {
        const message = `Audio ${this.url} failed (${response.status})`;
        throw [502, 503, 504].includes(response.status) &&
          !response.headers.has("retry-after")
          ? new Error(message)
          : new RefusedError(message);
      }
      // A server that ignores the range sends the start again: skip that.
      let skip = had;
      if (response.status === 206) {
        const from = /^bytes (\d+)-/.exec(
          response.headers.get("content-range") ?? "",
        )?.[1];
        if (Number(from) !== had)
          throw new RefusedError(
            `Audio ${this.url} went on from ${from}, not ${had}`,
          );
        skip = 0;
      }
      let sent = 0;
      const take = (chunk: Uint8Array) => {
        sent += chunk.length;
        const known = Math.min(skip, chunk.length);
        skip -= known;
        this.append(chunk.subarray(known));
        listen();
      };
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          take(value);
        }
      } else take(new Uint8Array(await response.arrayBuffer()));
      // Safari can end a broken body as if it were complete.
      const expected = response.headers.has("content-encoding")
        ? 0
        : Number(response.headers.get("content-length"));
      if (skip > 0 || sent < expected)
        throw new Error(`Audio ${this.url} was cut short at ${sent} bytes`);
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener("abort", abort);
      // Lets go of a refused answer's body; a finished one is not affected.
      controller.abort();
    }
  }

  private append(chunk: Uint8Array) {
    if (!chunk.length) return;
    const length = this.length + chunk.length;
    if (length > this.bytes.length) {
      const grown = new Uint8Array(Math.max(length, this.bytes.length * 2));
      grown.set(this.bytes.subarray(0, this.length));
      this.bytes = grown;
    }
    this.bytes.set(chunk, this.length);
    this.length = length;
    this.movedAt = performance.now();
    this.frames.read(this.bytes.subarray(0, length));
    this.decodeSoon();
  }
}
