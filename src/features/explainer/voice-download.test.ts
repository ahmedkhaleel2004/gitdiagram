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
    decode.mockReset().mockImplementation(async (data) => {
      decoded.push(new Uint8Array(data));
      return {
        duration: (data.byteLength / FRAME) * FRAME_SECONDS,
      } as AudioBuffer;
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
    expect(decoded.at(-1)).toEqual(file);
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
      expect(part).toEqual(file.slice(0, part.length));
    // Whole frames only: never a torn one for the decoder to choke on.
    for (const part of decoded) expect((part.length - 45) % FRAME).toBe(0);
  });

  it("plays the start while the whole file is still decoding", async () => {
    serve([[90_000, file.length]]);
    const finish: Array<(buffer: AudioBuffer) => void> = [];
    decode.mockImplementation(
      () => new Promise((resolve) => finish.push(resolve)),
    );
    const voice = download(() => 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(decode).toHaveBeenCalledTimes(2);
    finish[0]!({ duration: 5 } as AudioBuffer);
    await vi.advanceTimersByTimeAsync(10);
    expect(voice.seconds).toBeCloseTo(4.9, 5);
    finish[1]!({ duration: 21 } as AudioBuffer);
    await vi.advanceTimersByTimeAsync(10);
    expect(voice.seconds).toBe(Infinity);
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
    expect(decode).toHaveBeenCalledTimes(2);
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
