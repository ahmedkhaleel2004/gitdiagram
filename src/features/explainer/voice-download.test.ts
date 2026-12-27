import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Mp3Frames, VoiceDownload } from "./voice-download";

const URL = "/api/video/audio?beat=0";
const FRAME = 417; // MPEG-1, 128 kbps, 44.1 kHz, no padding
const FRAME_SECONDS = 1152 / 44_100;

function frames(
  count: number,
  header = [0xff, 0xfb, 0x90, 0xc4],
  size = FRAME,
) {
  const bytes = new Uint8Array(count * size);
  for (let n = 0; n < count; n++) {
    bytes.fill(n % 251, n * size, (n + 1) * size);
    bytes.set(header, n * size);
  }
  return bytes;
}

const id3 = (size: number, footer = false) => {
  const tag = new Uint8Array(10 + size + (footer ? 10 : 0));
  tag.set([0x49, 0x44, 0x33, 4, 0, footer ? 0x10 : 0]);
  tag.set([(size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127], 6);
  tag[9] = size & 127;
  return tag;
};

const join = (...parts: Uint8Array[]) =>
  new Uint8Array(parts.flatMap((part) => [...part]));

describe("Mp3Frames", () => {
  it.each([
    ["bare frames", new Uint8Array(0), 0],
    ["an ID3 tag", id3(300), 310],
    ["an ID3 tag with a footer", id3(300, true), 320],
  ])("counts whole frames after %s", (_, head, start) => {
    const all = join(head, frames(40));
    const counter = new Mp3Frames();
    for (let end = 0; end <= all.length; end += 97)
      counter.read(all.subarray(0, end));
    counter.read(all.subarray(0, all.length - 1));
    expect(counter.end).toBe(start + 39 * FRAME);
    counter.read(all);
    expect(counter.end).toBe(all.length);
    expect(counter.seconds).toBeCloseTo(40 * FRAME_SECONDS, 6);
  });

  it("knows MPEG-2 frames and padding", () => {
    const low = new Mp3Frames();
    // 64 kbps at 24 kHz: 192 bytes for 576 samples.
    low.read(frames(10, [0xff, 0xf3, 0x84, 0xc4], 192));
    expect([low.end, low.seconds]).toEqual([1920, expect.closeTo(0.24, 6)]);
    const padded = new Mp3Frames();
    padded.read(frames(10, [0xff, 0xfb, 0x92, 0xc4], 418));
    expect(padded.end).toBe(4180);
  });

  it("stops at anything that is not a frame", () => {
    const counter = new Mp3Frames();
    counter.read(join(frames(3), new Uint8Array(900), frames(3)));
    expect(counter.end).toBe(3 * FRAME);
    const text = new Mp3Frames();
    text.read(new TextEncoder().encode("<!doctype html><html>nothing here"));
    expect(text.seconds).toBe(0);
  });
});

const RATE = 8_000;
/** Quicker than toEqual, which walks a large file number by number. */
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
const lengthOf = (data: ArrayBuffer) => {
  const counter = new Mp3Frames();
  counter.read(new Uint8Array(data));
  return counter.seconds;
};
/** Speech, roughly: noise, with a pause of 0.1 s in every half second. */
const SPEECH = Float32Array.from({ length: 30 * RATE }, (_, n) =>
  n % 4000 > 3200 ? 0 : ((n * 7919) % 1000) / 1000 - 0.5,
);
function sound(seconds: number, delay = 0): AudioBuffer {
  const length = Math.round(seconds * RATE);
  let data = SPEECH.subarray(0, length);
  if (delay) {
    data = new Float32Array(length);
    data.set(SPEECH.subarray(0, length - delay), delay);
  }
  return {
    sampleRate: RATE,
    numberOfChannels: 1,
    length: data.length,
    duration: data.length / RATE,
    copyFromChannel: (target: Float32Array, _: number, from: number) =>
      target.set(data.subarray(from, from + target.length)),
  } as unknown as AudioBuffer;
}

describe("VoiceDownload", () => {
  const file = join(id3(35), frames(800)); // about 21 s
  const abort = () => new AbortController();
  type Step = number | "break" | "hang";

  /** Answers that send the file from the range asked for, step by step. */
  function serve(
    answers: Array<Step[] | Response | Error>,
    { ranges = true, length = false } = {},
  ) {
    const asked: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_: string, init: RequestInit) => {
        const range = new Headers(init.headers).get("range");
        asked.push(range);
        const answer = answers.shift();
        if (!answer) throw new Error("One request too many");
        if (answer instanceof Error) throw answer;
        if (answer instanceof Response) return answer;
        const from =
          range && ranges ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0;
        let at = from;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            // Each step waits for all that the one before it set going. How
            // streams and promises interleave differs between Node versions.
            await new Promise((resolve) => setTimeout(resolve, 1));
            const step = answer.shift();
            if (step === undefined) return controller.close();
            if (step === "break")
              return controller.error(new TypeError("network error"));
            if (step === "hang")
              return new Promise((_, reject) =>
                init.signal!.addEventListener("abort", () =>
                  reject(init.signal!.reason as Error),
                ),
              );
            const end = Math.min(file.length, step);
            controller.enqueue(file.slice(at, end));
            at = end;
          },
        });
        const headers: Record<string, string> = {};
        if (length) headers["content-length"] = String(file.length - from);
        if (from)
          headers["content-range"] =
            `bytes ${from}-${file.length - 1}/${file.length}`;
        return new Response(body, { status: from ? 206 : 200, headers });
      }),
    );
    return asked;
  }

  const decoded: Uint8Array[] = [];
  const decode = vi.fn<(data: ArrayBuffer) => Promise<AudioBuffer>>();
  const download = (
    position: () => number | null = () => null,
    onMore = () => {},
    signal = abort().signal,
  ) => new VoiceDownload(URL, signal, decode, position, onMore);

  beforeEach(() => {
    vi.useFakeTimers();
    decoded.length = 0;
    VoiceDownload.wholeOnly = false;
    decode.mockReset().mockImplementation(async (data) => {
      decoded.push(new Uint8Array(data));
      return sound(lengthOf(data));
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function whole(voice: VoiceDownload, ms = 1_000) {
    const done = vi.fn();
    void voice.whole.then(done);
    await vi.advanceTimersByTimeAsync(ms);
    expect(done).toHaveBeenCalledOnce();
    expect(same(decoded.at(-1)!, file)).toBe(true);
    expect(voice.seconds).toBe(Infinity);
  }

  it("decodes a growing start of the file, then all of it", async () => {
    serve([[30_000, 60_000, 90_000, 200_000, 250_000, file.length]]);
    const playable: number[] = [];
    const voice: VoiceDownload = download(
      () => 0,
      () => playable.push(voice.seconds),
    );
    await whole(voice);
    expect(playable.length).toBeGreaterThan(1);
    expect(playable).toEqual([...playable].sort((a, b) => a - b));
    for (const part of decoded)
      expect(same(part, file.subarray(0, part.length))).toBe(true);
    // Whole frames only: never a torn one for the decoder to choke on.
    for (const part of decoded) expect((part.length - 45) % FRAME).toBe(0);
  });

  /** Decodes that finish only when told to, by how much they hold. */
  function heldDecodes() {
    const held: Array<{ seconds: number; finish: () => void }> = [];
    decode.mockImplementation(
      (data) =>
        new Promise((resolve) => {
          const seconds = lengthOf(data);
          held.push({ seconds, finish: () => resolve(sound(seconds)) });
        }),
    );
    return held;
  }

  it("plays the start while the whole file is still decoding", async () => {
    serve([[90_000, file.length]]);
    const held = heldDecodes();
    const voice = download(() => 0);
    await vi.advanceTimersByTimeAsync(100);
    // Everything has arrived: the start at two lengths, and the whole file.
    expect(held).toHaveLength(3);
    const [first, half, all] = held;
    expect(half!.seconds).toBeLessThan(first!.seconds);
    expect(all!.seconds).toBeCloseTo(800 * FRAME_SECONDS, 5);
    first!.finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(voice.seconds).toBe(0); // not before it has been checked
    half!.finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(voice.seconds).toBeGreaterThan(3);
    expect(voice.seconds).toBeLessThan(first!.seconds);
    // The whole file is on its way: nothing more of its start.
    expect(held).toHaveLength(3);
    all!.finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(voice.seconds).toBe(Infinity);
    expect(voice.jumps).toBe(false);
  });

  it("keeps to its rules in whatever order bytes and decodes come", async () => {
    let seed = 1;
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2 ** 31;
    const later = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, random() * ms));
    let early = 0;
    for (let round = 0; round < 36; round++) {
      const slowness = [1, 20, 400, 4_000][round % 4]!;
      const network = [1, 50, 1_000][round % 3]!;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          let at = 0;
          return new Response(
            new ReadableStream<Uint8Array>({
              async pull(controller) {
                await later(network);
                if (at >= file.length) return controller.close();
                const end = at + 5_000 + Math.floor(random() * 90_000);
                controller.enqueue(file.slice(at, end));
                at = end;
              },
            }),
          );
        }),
      );
      const total = 800 * FRAME_SECONDS;
      let parts = 0;
      let wholes = 0;
      let started = 0;
      let position = 0;
      decode.mockImplementation(async (data) => {
        const seconds = lengthOf(data);
        const isWhole = data.byteLength === file.length;
        if (isWhole) wholes++;
        else {
          started++;
          // One copy at a time, or the first one's two lengths, and never
          // more than about 18 s past the player.
          expect(++parts).toBeLessThanOrEqual(started <= 2 ? 2 : 1);
          expect(seconds).toBeLessThan(position + 18.1);
        }
        await later(slowness);
        if (!isWhole) parts--;
        return sound(seconds);
      });
      const playable: number[] = [0];
      const voice: VoiceDownload = download(
        () => position,
        () => {
          // Two decodes had to agree before the first of it was let through.
          if (voice.seconds < Infinity) expect(started).toBeGreaterThan(1);
          expect(voice.seconds).toBeGreaterThan(playable.at(-1)!);
          playable.push(voice.seconds);
        },
      );
      const done = vi.fn();
      void voice.whole.then(done, done);
      for (let ms = 0; ms < 60_000 && !done.mock.calls.length; ms += 100) {
        await vi.advanceTimersByTimeAsync(100);
        if (voice.seconds > 0)
          position = Math.min(position + 0.1, voice.seconds, total);
        voice.decodeSoon();
      }
      expect(done.mock.calls[0]![0]).toBe(voice.buffer);
      expect([voice.seconds, voice.jumps, wholes]).toEqual([
        Infinity,
        false,
        1,
      ]);
      expect(VoiceDownload.wholeOnly).toBe(false);
      if (playable.length > 2) early++;
    }
    // Most orders do play some of it early; the rest had it all at once.
    expect(early).toBeGreaterThan(12);
  });

  it("ends each copy in a pause of the voice", async () => {
    serve([[90_000, "hang"]]);
    const voice = download(() => 0);
    await vi.advanceTimersByTimeAsync(10);
    const at = Math.round(voice.seconds * RATE) % 4000;
    expect(at).toBeGreaterThan(3200);
  });

  it("decodes no further ahead than the player needs", async () => {
    serve([[60_000, 120_000, 180_000, 240_000, 300_000, "hang"]]);
    const voice = download(() => 0);
    await vi.advanceTimersByTimeAsync(10);
    // Its two lengths of the first copy, and one or two more: not five.
    expect(decode.mock.calls.length).toBeLessThanOrEqual(4);
    expect(voice.seconds).toBeGreaterThan(5);
  });

  it("checks the first copy even behind a large tag", async () => {
    const tagged = join(id3(200_000), frames(800));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const body = new ReadableStream<Uint8Array>({
          start: (c) => c.enqueue(tagged.slice(0, 290_000)),
        });
        return new Response(body);
      }),
    );
    const voice = download(() => 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(VoiceDownload.wholeOnly).toBe(false);
    expect(voice.seconds).toBeGreaterThan(3);
  });

  // Decoders that treat part of a file in some other way than all of it.
  describe.each<[string, (data: ArrayBuffer, call: number) => AudioBuffer]>([
    [
      "delays each call by a different amount",
      (data, call) => sound(lengthOf(data), call * 37),
    ],
    [
      "rounds lengths to whole seconds",
      (data) => sound(Math.ceil(lengthOf(data) + 0.3)),
    ],
    ["claims the length of the whole file", () => sound(800 * FRAME_SECONDS)],
    [
      "refuses a cut file",
      (data) => {
        if (data.byteLength < file.length) throw new Error("Unfinished file");
        return sound(lengthOf(data));
      },
    ],
  ])("with a decoder that %s", (_, odd) => {
    it("plays nothing early and decodes the whole file once", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      serve([
        [60_000, 90_000, 200_000, file.length],
        [90_000, file.length],
      ]);
      let calls = 0;
      decode.mockImplementation(async (data) => {
        decoded.push(new Uint8Array(data));
        return odd(data, ++calls);
      });
      const more = vi.fn();
      const voice = download(() => 0, more);
      await whole(voice);
      expect(more).toHaveBeenCalledOnce();
      expect(voice.jumps).toBe(false);
      const wholes = decoded.filter((d) => d.length === file.length);
      expect(wholes).toHaveLength(1);
      expect(warn).toHaveBeenCalledOnce();
      // The next film does not try again, nor say so again.
      decoded.length = 0;
      await whole(download(() => 0));
      expect(decoded).toHaveLength(1);
      expect(warn).toHaveBeenCalledOnce();
    });
  });

  it("stays with the copy that plays when a later one differs", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    serve([[60_000, 120_000, 200_000, file.length]]);
    let calls = 0;
    decode.mockImplementation(async (data) =>
      sound(lengthOf(data), ++calls > 2 ? 25 : 0),
    );
    const playable: number[] = [];
    const voice: VoiceDownload = download(
      () => 0,
      () => playable.push(voice.seconds),
    );
    await vi.advanceTimersByTimeAsync(100);
    // The first copy, then the whole file, marked as not joining on.
    expect(playable).toEqual([expect.any(Number), Infinity]);
    expect(voice.jumps).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("decodes once, at the end, while nobody is playing", async () => {
    serve([[100_000, 200_000, file.length]]);
    await whole(download());
    expect(decode).toHaveBeenCalledOnce();
  });

  it.each([
    ["the server sends the rest", true],
    ["the server ignores the range", false],
  ])("goes on after two breaks when %s", async (_, ranges) => {
    const asked = serve(
      [
        [40_000, "break"],
        [40_000, 200_000, "break"],
        [260_000, file.length],
      ],
      { ranges },
    );
    await whole(download());
    expect(asked).toEqual([null, "bytes=40000-", "bytes=200000-"]);
  });

  it("opens a silent connection again", async () => {
    const asked = serve([[90_000, "hang"], [file.length]]);
    await whole(download(), 11_000);
    expect(asked).toEqual([null, "bytes=90000-"]);
  });

  it("does not take a short answer for the whole file", async () => {
    const asked = serve([[90_000], [file.length]], { length: true });
    await whole(download());
    expect(asked).toHaveLength(2);
  });

  it("is done when the break came after the last byte", async () => {
    serve([
      [file.length, "break"],
      new Response(null, {
        status: 416,
        headers: { "content-range": `bytes */${file.length}` },
      }),
    ]);
    await whole(download());
  });

  it("rides out ten seconds offline", async () => {
    const offline = Array.from({ length: 5 }, () => new TypeError("offline"));
    serve([[90_000, "break"], ...offline, [file.length]]);
    await whole(download(), 14_000);
  });

  it("gives up after a minute without a byte", async () => {
    const offline = Array.from({ length: 40 }, () => new TypeError("offline"));
    serve([[90_000, "break"], ...offline]);
    const failed = vi.fn();
    void download().whole.catch(failed);
    await vi.advanceTimersByTimeAsync(55_000);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(failed).toHaveBeenCalledOnce();
  });

  it("starts when the connection is back within ten seconds", async () => {
    const offline = Array.from({ length: 5 }, () => new TypeError("offline"));
    serve([...offline, [file.length]]);
    await whole(download(), 12_000);
  });

  it.each([
    ["an offline start for a while", new TypeError("offline"), 6, 20_000],
    ["a broken gateway once more", new Response("", { status: 503 }), 2, 1_000],
    ["a refusal never", new Response("", { status: 429 }), 1, 1_000],
  ])("tries %s", async (_, answer, tries, ms) => {
    const asked = serve(Array.from({ length: 20 }, () => answer));
    const failed = vi.fn();
    void download().whole.catch(failed);
    await vi.advanceTimersByTimeAsync(ms);
    expect(failed).toHaveBeenCalledOnce();
    expect(asked.length).toBeGreaterThanOrEqual(tries);
    if (tries < 6) expect(asked).toHaveLength(tries);
  });

  it("waits for the whole file, and says so, when a part won't decode", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    serve([[90_000, 200_000, file.length]]);
    decode.mockRejectedValueOnce(new Error("no"));
    const voice = download(() => 0);
    await whole(voice);
    // Two lengths of the start, then all of it.
    expect(decode).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("stops asking once the player closes", async () => {
    const closing = abort();
    const asked = serve([[90_000, "break"], [file.length]]);
    const failed = vi.fn();
    void download(undefined, undefined, closing.signal).whole.catch(failed);
    await vi.advanceTimersByTimeAsync(100);
    closing.abort();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked).toHaveLength(1);
    expect(failed.mock.calls[0]![0]).toHaveProperty("name", "AbortError");
  });
});
