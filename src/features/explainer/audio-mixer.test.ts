import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExplainerAudio, type SfxCue } from "./audio-mixer";
import * as timeStretch from "./time-stretch";
import type { VideoArtifact } from "./types";
import { VoiceDownload } from "./voice-download";

// A Web Audio stand-in: a clock the test moves by hand, and buffers that are
// plain sample arrays. JSDOM has no Worker, so stretching runs in place.

const SAMPLE_RATE = 8_000;

class FakeBuffer {
  private data: Float32Array[];
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.data = Array.from(
      { length: numberOfChannels },
      () => new Float32Array(length),
    );
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  getChannelData(index: number) {
    return this.data[index]!;
  }
  copyFromChannel(target: Float32Array, index: number, from = 0) {
    target.set(this.data[index]!.subarray(from, from + target.length));
  }
  copyToChannel(source: Float32Array, index: number) {
    this.data[index]!.set(source);
  }
}

interface FakeSource {
  buffer: FakeBuffer | null;
  playbackRate: { value: number };
  connect: (node: unknown) => unknown;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

class FakeContext {
  static last: FakeContext;
  sampleRate = SAMPLE_RATE;
  currentTime = 0;
  outputLatency = 0;
  baseLatency = 0;
  state: AudioContextState = "suspended";
  onstatechange: (() => void) | null = null;
  destination = {};
  sources: FakeSource[] = [];
  resumeGate: Promise<void> = Promise.resolve();
  constructor() {
    FakeContext.last = this;
  }
  resume() {
    return this.resumeGate.then(() => {
      this.state = "running";
    });
  }
  suspend = vi.fn(() => {
    this.state = "suspended";
    return Promise.resolve();
  });
  close() {
    return Promise.resolve();
  }
  setState(state: AudioContextState) {
    this.state = state;
    this.onstatechange?.();
  }
  createDynamicsCompressor() {
    return {
      threshold: { value: 0 },
      ratio: { value: 0 },
      connect: (node: unknown) => node,
    };
  }
  createGain() {
    return {
      gain: {
        value: 1,
        setTargetAtTime: vi.fn(),
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: (node: unknown) => node,
      disconnect: vi.fn(),
    };
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return new FakeBuffer(channels, length, sampleRate);
  }
  createBufferSource() {
    const source: FakeSource = {
      buffer: null,
      playbackRate: { value: 1 },
      connect: (node: unknown) => node,
      start: vi.fn(),
      stop: vi.fn(),
    };
    this.sources.push(source);
    return source;
  }
  async decodeAudioData() {
    // One second of a tone: long enough to stretch, quick to do it.
    const buffer = new FakeBuffer(1, SAMPLE_RATE, SAMPLE_RATE);
    const data = buffer.getChannelData(0);
    for (let n = 0; n < data.length; n++)
      data[n] = Math.sin((2 * Math.PI * 220 * n) / SAMPLE_RATE);
    return buffer;
  }
}

const artifact = {
  meta: { owner: "acme", repo: "demo" },
  createdAt: "2026-09-25T00:00:00.000Z",
  voices: [{ start: 0 }],
} as unknown as VideoArtifact;

async function loaded(holdRate = 2) {
  const mixer = new ExplainerAudio(artifact, [], holdRate);
  await mixer.load();
  return { mixer, context: FakeContext.last };
}

/** The narration source scheduled by the latest play. */
const voiceSource = (context: FakeContext) =>
  context.sources.filter((source) => source.buffer).at(-1)!;

beforeEach(() => {
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(new ArrayBuffer(8))),
  );
});

afterEach(() => {
  VoiceDownload.wholeOnly = false;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ExplainerAudio", () => {
  it("keeps the context unlocked by a tap before the stage provides its effects", async () => {
    const mixer = new ExplainerAudio(artifact, []);
    await mixer.unlock();
    const context = FakeContext.last;
    expect(context.state).toBe("running");
    await mixer.load([{ name: "tick", gain: 0, t: 0 }]);
    expect(FakeContext.last).toBe(context);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(context.sources).toHaveLength(0);
    expect(await mixer.play(0)).toBe(true);
    mixer.dispose();
  });

  it("keeps the narration playable when an effect is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes("/sfx/")
        ? new Response(null, { status: 429 })
        : new Response(new ArrayBuffer(8)),
    );
    const mixer = new ExplainerAudio(artifact, [
      { name: "tick", gain: 0, t: 0 },
    ]);
    await mixer.load();
    await mixer.play(0);
    expect(voiceSource(FakeContext.last).start).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    mixer.dispose();
  });

  it("still reports missing narration", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(loaded()).rejects.toThrow("failed (404)");
    expect(fetch).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
  });

  it("sets the output level before playback and smooths live adjustments", async () => {
    const gains = vi.spyOn(FakeContext.prototype, "createGain");
    const mixer = new ExplainerAudio(artifact, []);
    mixer.setVolume(0.9);
    await mixer.load();
    const output = gains.mock.results.at(-1)!.value.gain;
    expect(output.value).toBe(0.9);
    await mixer.play(0);
    FakeContext.last.currentTime = 1;
    mixer.setVolume(0.35);
    expect(output.setTargetAtTime).toHaveBeenCalledWith(0.35, 1, 0.005);
    expect(mixer.isPlaying).toBe(true);
  });

  it("never runs the clock back before the point playback starts from", async () => {
    const { mixer, context } = await loaded();
    context.currentTime = 10;
    await mixer.play(4);
    // Sound starts a moment after the call; the clock holds until then.
    expect(mixer.currentTime()).toBe(4);
    context.currentTime = 10.03;
    expect(mixer.currentTime()).toBe(4);
    context.currentTime = 11.05;
    expect(mixer.currentTime()).toBeCloseTo(5, 5);
  });

  it("holds the picture back by the output latency", async () => {
    const { mixer, context } = await loaded();
    context.outputLatency = 0.2;
    await mixer.play(0);
    context.currentTime = 1.05;
    expect(mixer.currentTime()).toBeCloseTo(0.8, 5);
    expect(mixer.pause()).toBeCloseTo(0.8, 5);
  });

  it("pauses when the system suspends the sound", async () => {
    const { mixer, context } = await loaded();
    const interrupted = vi.fn();
    mixer.onInterrupted = interrupted;
    await mixer.play(0);
    context.currentTime = 2.05;
    context.setState("interrupted" as AudioContextState);
    expect(mixer.isPlaying).toBe(false);
    expect(interrupted).toHaveBeenCalledOnce();
    expect(voiceSource(context).stop).toHaveBeenCalled();
    context.currentTime = 5;
    expect(mixer.currentTime()).toBeCloseTo(2, 5);
  });

  it("starts at a speed chosen while play was still waiting", async () => {
    const { mixer, context } = await loaded();
    let open = () => {};
    context.resumeGate = new Promise((resolve) => (open = resolve));
    const playing = mixer.play(0);
    const speeding = mixer.setRate(1.25);
    await speeding;
    open();
    await playing;
    expect(mixer.isPlaying).toBe(true);
    // The narration scheduled is the 1.25× stretch, and the clock agrees.
    expect(voiceSource(context).buffer!.length).toBe(
      Math.round(SAMPLE_RATE / 1.25),
    );
    context.currentTime += 1;
    expect(mixer.currentTime()).toBeCloseTo(1.25 * (1 - 0.05), 5);
  });

  it("keeps stretched narration for the current and hold speeds only", async () => {
    const stretch = vi.spyOn(timeStretch, "stretchChannels");
    const { mixer } = await loaded(2);
    await mixer.setRate(2);
    await mixer.setRate(1.25);
    await mixer.setRate(1.5);
    expect(stretch).toHaveBeenCalledTimes(3);
    // 2× (the hold speed) was kept; 1.25× was let go.
    await mixer.setRate(2);
    expect(stretch).toHaveBeenCalledTimes(3);
    await mixer.setRate(1.25);
    expect(stretch).toHaveBeenCalledTimes(4);
  });

  it("counts both the base and the output latency", async () => {
    const { mixer, context } = await loaded();
    context.outputLatency = 0.2;
    context.baseLatency = 0.01;
    await mixer.play(0);
    context.currentTime = 1.05;
    expect(mixer.currentTime()).toBeCloseTo(0.79, 5);
  });

  it("never steps the clock back when the output latency grows", async () => {
    const { mixer, context } = await loaded();
    await mixer.play(0);
    context.currentTime = 1.05;
    expect(mixer.currentTime()).toBeCloseTo(1, 5);
    // A Bluetooth device connects mid-play.
    context.outputLatency = 0.3;
    context.currentTime = 1.15;
    expect(mixer.currentTime()).toBeCloseTo(1, 5);
    context.currentTime = 1.55;
    expect(mixer.currentTime()).toBeCloseTo(1.2, 5);
  });

  it("reports that a play a pause replaced never started", async () => {
    const { mixer, context } = await loaded();
    let open = () => {};
    context.resumeGate = new Promise((resolve) => (open = resolve));
    const playing = mixer.play(0);
    mixer.pause();
    open();
    expect(await playing).toBe(false);
    expect(mixer.isPlaying).toBe(false);
    expect(context.sources).toHaveLength(0);
  });

  it("starts a waiting play where a seek moved it", async () => {
    const { mixer, context } = await loaded();
    let open = () => {};
    context.resumeGate = new Promise((resolve) => (open = resolve));
    const playing = mixer.play(0);
    mixer.seek(0.5);
    open();
    expect(await playing).toBe(true);
    expect(voiceSource(context).start).toHaveBeenCalledWith(0.05, 0.5);
    expect(mixer.currentTime()).toBe(0.5);
  });

  it("lets the audio device go while paused", async () => {
    const { mixer, context } = await loaded();
    expect(await mixer.play(0)).toBe(true);
    mixer.pause();
    expect(context.suspend).toHaveBeenCalledOnce();
  });

  it("reports sound that cannot resume to the caller", async () => {
    const { mixer, context } = await loaded();
    context.resumeGate = Promise.reject(new Error("not allowed"));
    await expect(mixer.play(0)).rejects.toThrow("not allowed");
    expect(mixer.isPlaying).toBe(false);
  });

  it("stops stretching once disposed", async () => {
    const stretch = vi.spyOn(timeStretch, "stretchChannels");
    const { mixer, context } = await loaded();
    const createBuffer = vi.spyOn(context, "createBuffer");
    const speeding = mixer.setRate(1.5);
    mixer.dispose();
    await speeding;
    expect(stretch).not.toHaveBeenCalled();
    expect(createBuffer).not.toHaveBeenCalled();
  });

  it("stops a play waiting on the stretch worker once disposed", async () => {
    // A worker that answers (unstretched) until told to stop answering.
    let answering = true;
    const workers: Array<{ terminate: ReturnType<typeof vi.fn> }> = [];
    vi.stubGlobal(
      "Worker",
      class {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror = null;
        terminate = vi.fn();
        constructor() {
          workers.push(this);
        }
        postMessage(data: { id: number; channels: Float32Array[] }) {
          if (answering)
            queueMicrotask(() =>
              this.onmessage?.({
                data: { id: data.id, channels: data.channels },
              }),
            );
        }
      },
    );
    const { mixer, context } = await loaded();
    await mixer.setRate(1.5);
    answering = false;
    const createBuffer = vi.spyOn(context, "createBuffer");
    // 1.25× lets the 1.5× narration go, so the play must stretch it again.
    const speeding = mixer.setRate(1.25);
    const playing = mixer.play(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    mixer.dispose();
    await speeding;
    expect(await playing).toBe(false);
    expect(workers[0]!.terminate).toHaveBeenCalled();
    expect(createBuffer).not.toHaveBeenCalled();
    expect(mixer.isPlaying).toBe(false);
  });
});

describe("ExplainerAudio while the narration downloads", () => {
  const FRAME_SECONDS = 1152 / 44_100;
  /** A narration of silent MP3 frames, fed to the player by the second. */
  function stream() {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(new ReadableStream({ start: (c) => void (body = c) })),
    );
    vi.spyOn(FakeContext.prototype, "decodeAudioData").mockImplementation(
      (async (data: ArrayBuffer) =>
        new FakeBuffer(
          1,
          Math.round((data.byteLength / 417) * FRAME_SECONDS * SAMPLE_RATE),
          SAMPLE_RATE,
        )) as () => Promise<FakeBuffer>,
    );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    return {
      async arrive(seconds: number) {
        const frames = Math.round(seconds / FRAME_SECONDS);
        const bytes = new Uint8Array(frames * 417);
        for (let n = 0; n < frames; n++)
          bytes.set([0xff, 0xfb, 0x90, 0xc4], n * 417);
        body.enqueue(bytes);
        await settle();
        await settle();
      },
      async finish() {
        body.close();
        await settle();
        await settle();
      },
      async fail() {
        // Not a retry this test should wait for: the server refuses.
        vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 404 }));
        body.error(new TypeError("network error"));
        // It asks again after a pause; the error is logged when that is over.
        await vi.waitFor(() => expect(console.error).toHaveBeenCalled(), 5_000);
      },
    };
  }

  async function started(cues: SfxCue[] = []) {
    const narration = stream();
    const mixer = new ExplainerAudio(artifact, cues);
    let ready = false;
    const loading = mixer.load().then(() => (ready = true));
    await narration.arrive(2);
    expect(ready).toBe(false);
    await narration.arrive(2);
    await loading;
    const context = FakeContext.last;
    context.sources.length = 0;
    await mixer.play(0);
    return { narration, mixer, context };
  }

  it("starts early and joins the rest on to the sample", async () => {
    const { narration, mixer, context } = await started([
      { name: "tick", gain: 0, t: 1 },
      { name: "tick", gain: 0, t: 5 },
    ]);
    const [first, early] = context.sources;
    expect(first!.start).toHaveBeenCalledWith(0.05, 0);
    // The second effect waits for the narration around it.
    expect(early!.start).toHaveBeenCalledWith(1.05);
    expect(context.sources).toHaveLength(2);
    const stop = first!.stop.mock.calls[0]![0] as number;

    context.currentTime = 2;
    await narration.arrive(16);
    await narration.finish();
    const [, , second, late] = context.sources;
    const [at, offset] = second!.start.mock.calls[0] as [number, number];
    expect(at).toBe(stop);
    expect(offset * SAMPLE_RATE).toBeCloseTo((stop - 0.05) * SAMPLE_RATE, 6);
    expect(late!.start).toHaveBeenCalledWith(5.05);
    // Whatever came last is the whole narration, played to its own end.
    expect(
      context.sources.filter((s) => s.buffer!.duration > 1).at(-1)!.stop,
    ).not.toHaveBeenCalled();
    expect(mixer.currentTime()).toBeCloseTo(1.95, 5);
    mixer.dispose();
  });

  it("fades in a whole narration that does not match its start", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { narration, mixer, context } = await started();
    const gains = vi.spyOn(context, "createGain");
    vi.mocked(context.decodeAudioData).mockImplementation(async () => {
      const buffer = new FakeBuffer(1, 10 * SAMPLE_RATE, SAMPLE_RATE);
      buffer.getChannelData(0).fill(0.5);
      return buffer;
    });
    await narration.arrive(6);
    await narration.finish();
    const [first, second] = context.sources;
    const at = second!.start.mock.calls[0]![0] as number;
    expect(at).toBe(first!.stop.mock.calls[0]![0]);
    const { gain } = gains.mock.results[0]!.value;
    expect(gain.setValueAtTime).toHaveBeenCalledWith(0, at);
    expect(gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, at + 0.015);
    expect(warn).toHaveBeenCalledOnce();
    expect(mixer.isPlaying).toBe(true);
    mixer.dispose();
  });

  it("holds the clock when it runs dry and goes on by itself", async () => {
    const { narration, mixer, context } = await started();
    context.currentTime = 9;
    const held = mixer.currentTime();
    expect(held).toBeGreaterThan(3);
    expect(held).toBeLessThan(4);
    expect(mixer.isPlaying).toBe(true);
    expect(mixer.isWaiting).toBe(true);

    await narration.arrive(10);
    expect(mixer.isWaiting).toBe(false);
    expect(mixer.currentTime()).toBe(held);
    context.currentTime = 10.05;
    expect(mixer.currentTime()).toBeCloseTo(held + 1, 5);
    mixer.dispose();
  });

  it("waits at a moment that has not arrived, and starts there", async () => {
    const { narration, mixer, context } = await started();
    expect(await mixer.play(12)).toBe(true);
    context.currentTime = 5;
    expect(mixer.currentTime()).toBe(12);
    expect(mixer.isWaiting).toBe(true);
    context.sources.length = 0;
    await narration.arrive(20);
    expect(voiceSource(context).start).toHaveBeenCalledWith(5.05, 12);
    context.currentTime = 7.05;
    expect(mixer.currentTime()).toBeCloseTo(14, 5);
    mixer.dispose();
  });

  it("stays paused when more arrives, and changes speed once all of it has", async () => {
    const { narration, mixer, context } = await started();
    context.currentTime = 1.05;
    expect(mixer.pause()).toBeCloseTo(1, 5);
    context.sources.length = 0;
    const speeding = mixer.setRate(2);
    await narration.arrive(6);
    expect(context.sources).toHaveLength(0);
    await mixer.play(1);
    // Still at normal speed, and more is decoded before it is needed.
    context.currentTime += 1.8;
    mixer.currentTime();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(voiceSource(context).buffer!.duration).toBeGreaterThan(9);
    expect(mixer.isWaiting).toBe(false);
    await narration.finish();
    await speeding;
    // Ten seconds, re-timed whole.
    expect(voiceSource(context).buffer!.duration).toBeCloseTo(5, 1);
    mixer.dispose();
  });

  it("plays what arrived before saying the rest is lost, once", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { narration, mixer, context } = await started();
    const lost = vi.fn();
    mixer.onLost = lost;
    await narration.fail();
    expect(logged).toHaveBeenCalledOnce();
    context.currentTime = 2;
    mixer.currentTime();
    expect(lost).not.toHaveBeenCalled();
    context.currentTime = 9;
    mixer.currentTime();
    mixer.currentTime();
    expect(lost).toHaveBeenCalledOnce();
    mixer.dispose();
  });

  it("is ready only once there is sound to play from where a reel is", async () => {
    const narration = stream();
    const mixer = new ExplainerAudio(artifact, []);
    let ready = false;
    const loading = mixer.load([], () => 6).then(() => (ready = true));
    await narration.arrive(8);
    expect(ready).toBe(false);
    await narration.arrive(2);
    await loading;
    mixer.dispose();
  });
});

describe("ExplainerAudio on a shared output", () => {
  it("plays into the feed's context and never suspends or closes it", async () => {
    const context = new FakeContext();
    const close = vi.spyOn(context, "close");
    const destination = { connect: vi.fn() };
    const mixer = new ExplainerAudio(artifact, [], 2, {
      context: context as unknown as AudioContext,
      destination: destination as unknown as AudioNode,
    });
    await mixer.load();
    // No context of its own: the one the feed unlocked is the one it uses.
    expect(FakeContext.last).toBe(context);
    expect(context.onstatechange).toBeNull();
    expect(await mixer.play(0)).toBe(true);
    expect(voiceSource(context).start).toHaveBeenCalled();
    mixer.pause();
    expect(context.suspend).not.toHaveBeenCalled();
    mixer.dispose();
    expect(close).not.toHaveBeenCalled();
    expect(context.state).toBe("running");
  });
});
