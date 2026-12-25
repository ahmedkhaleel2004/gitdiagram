import { readSiteData } from "~/lib/read-site-data";
import { ENGINE_VERSION, MASTER_GAIN, SFX_PEAK_DB, sfxGain } from "./engine";
import { voiceClipUrl } from "./file-url";
import { stretchChannels } from "./time-stretch";
import type { StretchResponse } from "./time-stretch.worker";
import type { VideoArtifact } from "./types";
import { AHEAD_SECONDS, ENOUGH_SECONDS, VoiceDownload } from "./voice-download";

// The browser is the mixing desk: narration clips on the beat clock and the
// scene engine's sound effects. No music bed; the voice carries the film.

const ENGINE = "/video-engine";
export interface SfxCue {
  name: string;
  t: number;
  gain: number;
  /** Playback rate; the engine varies it so repeats never sound identical. */
  rate?: number;
}

/** Sound is scheduled this far ahead of the call that starts it. */
const START_DELAY = 0.05;
/** A clip that can't join on exactly comes in over this long, so no click. */
const FADE_IN = 0.015;

/** Work cut short because the player closed. */
const closed = () => new DOMException("The player closed.", "AbortError");

const isClosed = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

/**
 * Runs time-stretching in a worker, so a speed change never freezes the page.
 * Without workers (tests, very old browsers) it runs here, after a yield.
 * Once disposed, every stretch, waiting or new, rejects with an AbortError.
 */
class Stretcher {
  private worker: Worker | null = null;
  private failed = typeof Worker === "undefined";
  private disposed = false;
  private next = 0;
  private waiting = new Map<
    number,
    {
      resolve: (channels: Float32Array<ArrayBuffer>[] | null) => void;
      reject: (error: DOMException) => void;
    }
  >();

  get offThread() {
    return !this.failed;
  }

  async stretch(
    channels: Float32Array[],
    sampleRate: number,
    rate: number,
  ): Promise<Float32Array<ArrayBuffer>[]> {
    if (this.disposed) throw closed();
    const worker = this.start();
    if (worker) {
      const id = ++this.next;
      // Copies: the originals belong to the decoded AudioBuffer.
      const copies = channels.map((channel) => channel.slice());
      // Null: the worker failed, so the work is done here instead.
      const result = await new Promise<Float32Array<ArrayBuffer>[] | null>(
        (resolve, reject) => {
          this.waiting.set(id, { resolve, reject });
          worker.postMessage(
            { id, channels: copies, sampleRate, rate },
            copies.map((channel) => channel.buffer),
          );
        },
      );
      if (result) return result;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (this.disposed) throw closed();
    return stretchChannels(channels, sampleRate, rate);
  }

  dispose() {
    this.disposed = true;
    this.worker?.terminate();
    this.worker = null;
    this.failed = true;
    for (const { reject } of this.waiting.values()) reject(closed());
    this.waiting.clear();
  }

  private start(): Worker | null {
    if (this.worker || this.failed) return this.worker;
    try {
      const worker = new Worker(
        new URL("./time-stretch.worker.ts", import.meta.url),
        { type: "module" },
      );
      worker.onmessage = (event: MessageEvent<StretchResponse>) => {
        this.waiting.get(event.data.id)?.resolve(event.data.channels);
        this.waiting.delete(event.data.id);
      };
      // A worker that cannot load (blocked, unsupported) falls back to here.
      worker.onerror = () => {
        worker.terminate();
        this.worker = null;
        this.failed = true;
        for (const { resolve } of this.waiting.values()) resolve(null);
        this.waiting.clear();
      };
      this.worker = worker;
    } catch {
      this.failed = true;
    }
    return this.worker;
  }
}

/**
 * A sound output several players share (the reels feed): one context, which
 * a single tap unlocks for every video after it. Players on it never suspend
 * or close it; whoever made it owns that.
 */
export interface SharedAudioOutput {
  context: AudioContext;
  destination: AudioNode;
}

export class ExplainerAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly downloads = new AbortController();
  private clips: VoiceDownload[] = [];
  /** Every clip whole. */
  private narration: Promise<AudioBuffer[]> = Promise.resolve([]);
  /** Why the rest of the narration will never come. */
  private lost: unknown = null;
  private effects = new Map<string, AudioBuffer>();
  private sources = new Set<AudioScheduledSourceNode>();
  private startedAt = 0;
  private offset = 0;
  /** Sound is scheduled up to this moment of the film; the clock waits there. */
  private scheduledTo = 0;
  /** Where a play still waiting will start; a seek meanwhile moves it. */
  private startFrom = 0;
  /** The latest time reported while playing; the clock never goes back. */
  private heard = 0;
  private playing = false;
  private volume = 1;
  private output: GainNode | null = null;
  /** Video seconds per real second. */
  private rate = 1;
  /** The latest speed asked for; an older request still preparing yields. */
  private wantedRate = 1;
  /** Bumped by every play and pause, so a play that waited never overrides. */
  private ticket = 0;
  /**
   * Narration re-timed for a speed, so voices keep their pitch. Only the
   * current speed and the press-and-hold speed are kept (a minute of mono
   * narration is about 10 MB of samples per speed).
   */
  private stretched = new Map<number, Promise<AudioBuffer[]>>();
  private stretcher = new Stretcher();
  /** Called when the system stops the sound (a call, another app), which pauses playback. */
  onInterrupted: (() => void) | null = null;
  /** Called when playback needs narration that could not be downloaded. */
  onLost: (() => void) | null = null;

  constructor(
    private readonly artifact: VideoArtifact,
    private cues: SfxCue[],
    private readonly holdRate = 2,
    private readonly shared: SharedAudioOutput | null = null,
  ) {}

  /** Unlock in the tap itself, even if the frame hasn't sent its cues yet. */
  async unlock() {
    this.context ??= this.shared?.context ?? new AudioContext();
    await this.context.resume();
  }

  /**
   * Fetch the sound. Done once the effects are in and there is enough
   * narration to play on from `position`; the rest keeps coming, and the
   * clock waits for it if it ever has to.
   */
  async load(cues = this.cues, position = () => 0): Promise<void> {
    this.cues = cues;
    const context = this.context ?? this.shared?.context ?? new AudioContext();
    this.context = context;
    // iOS suspends the context for a call or an app switch; the picture
    // follows the audio clock, so pause rather than show a frozen "playing".
    // A shared context's owner watches it instead.
    if (!this.shared)
      context.onstatechange = () => {
        if (!this.playing || context.state === "running") return;
        this.pause();
        this.onInterrupted?.();
      };
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.ratio.value = 4;
    this.master = context.createGain();
    this.master.gain.value = MASTER_GAIN;
    this.master.connect(compressor);
    // Adjust the finished mix so the compressor never fights the slider.
    // Reels have one volume control on the feed's shared output.
    if (this.shared) compressor.connect(this.shared.destination);
    else {
      this.output = context.createGain();
      this.output.gain.value = this.volume;
      compressor.connect(this.output).connect(context.destination);
    }

    const decode = async (url: string, timeout: number) => {
      const data = await readSiteData(
        url,
        async (response) => {
          if (!response.ok)
            throw new Error(`Audio ${url} failed (${response.status})`);
          return response.arrayBuffer();
        },
        { signal: this.downloads.signal, timeout },
      );
      return context.decodeAudioData(data);
    };
    const names = [...new Set(this.cues.map((cue) => cue.name))].filter(
      (name) => name in SFX_PEAK_DB,
    );
    let loaded = false;
    const enough = new Promise<void>((resolve) => {
      this.clips = this.artifact.voices.map(
        (voice, index) =>
          new VoiceDownload(
            voiceClipUrl(this.artifact, index),
            this.downloads.signal,
            (data) => context.decodeAudioData(data),
            () => {
              if (!loaded) return position() - voice.start;
              return this.playing ? this.clock() - voice.start : null;
            },
            () => {
              if (this.arrived() >= position() + ENOUGH_SECONDS) resolve();
              this.schedule();
            },
          ),
      );
    });
    this.narration = Promise.all(this.clips.map((clip) => clip.whole));
    this.narration.catch((error: unknown) => {
      if (this.downloads.signal.aborted) return;
      this.lost = error;
      console.error("[gitdiagram] Could not load the narration:", error);
    });
    const [, effects] = await Promise.all([
      Promise.race([enough, this.narration]),
      Promise.all(
        names.map(async (name) => {
          // A missing click or whoosh must never take the narration down.
          try {
            const buffer = await decode(
              `${ENGINE}/assets/sfx/${name}.mp3?v=${ENGINE_VERSION}`,
              4000,
            );
            return [name, buffer] as const;
          } catch (error) {
            if (this.downloads.signal.aborted) throw error;
            console.warn(
              `[gitdiagram] Could not load the ${name} sound effect:`,
              error,
            );
            return null;
          }
        }),
      ),
    ]);
    this.effects = new Map(effects.filter((entry) => entry !== null));
    loaded = true;
  }

  /** Narration is here up to this moment of the film; Infinity once it all is. */
  private arrived(): number {
    return Math.min(
      ...this.clips.map(
        (clip, index) => this.artifact.voices[index]!.start + clip.seconds,
      ),
    );
  }

  /** The speed it plays at, which a new choice may still be on its way to. */
  get speed() {
    return this.rate;
  }

  get isPlaying() {
    return this.playing;
  }

  /** Smooth changes over a few milliseconds to avoid clicks during a drag. */
  setVolume(volume: number) {
    this.volume = volume;
    if (this.output && this.context)
      this.output.gain.setTargetAtTime(volume, this.context.currentTime, 0.005);
  }

  /**
   * Where the listener is in the video: sound leaves the speakers the
   * context's base and output latency after its clock (a lot on Bluetooth),
   * so the picture waits for it. Never before the point playback started
   * from, and never back: the output latency is re-estimated while playing.
   */
  currentTime(): number {
    const time = this.clock();
    if (this.playing && this.scheduledTo - time < AHEAD_SECONDS) {
      for (const clip of this.clips) clip.decodeSoon();
      if (this.isWaiting && this.lost) {
        this.lost = null;
        this.onLost?.();
      }
    }
    return time;
  }

  /** Playing, but the clock has reached narration that is still to come. */
  get isWaiting() {
    return this.playing && this.heard >= this.scheduledTo;
  }

  private clock(): number {
    const context = this.context;
    if (!context || !this.playing) return this.offset;
    let latency = 0;
    for (const value of [context.outputLatency, context.baseLatency])
      if (Number.isFinite(value) && value > 0) latency += value;
    const heard = context.currentTime - this.startedAt - latency;
    this.heard = Math.max(
      this.heard,
      Math.min(this.offset + Math.max(0, heard) * this.rate, this.scheduledTo),
    );
    return this.heard;
  }

  /**
   * Narration re-timed for a speed, null at normal speed; later calls share
   * the same work. It takes the whole narration, so until that is here a
   * speed change waits and playback carries on as it was. Rejects with an
   * AbortError once the player is disposed.
   */
  prepare(rate: number): Promise<AudioBuffer[] | null> {
    const context = this.context;
    if (!context || rate === 1) return Promise.resolve(null);
    let pending = this.stretched.get(rate);
    if (!pending) {
      pending = (async () => {
        const voices: AudioBuffer[] = [];
        for (const voice of await this.narration) {
          const channels = Array.from(
            { length: voice.numberOfChannels },
            (_, index) => voice.getChannelData(index),
          );
          const output = await this.stretcher.stretch(
            channels,
            voice.sampleRate,
            rate,
          );
          if (this.context !== context) throw closed();
          const buffer = context.createBuffer(
            output.length,
            output[0]!.length,
            voice.sampleRate,
          );
          output.forEach((data, index) => buffer.copyToChannel(data, index));
          voices.push(buffer);
        }
        return voices;
      })();
      this.stretched.set(rate, pending);
    }
    return pending;
  }

  /**
   * Stretch a speed ahead of time, only where it costs the page nothing
   * (in a worker); otherwise it waits until that speed is asked for.
   */
  prewarm(rate: number) {
    if (this.stretcher.offThread)
      this.prepare(rate).catch(() => {
        // Closed, or it fails again when the speed is asked for.
      });
  }

  /** Change speed; playback carries on from the same moment. */
  async setRate(rate: number): Promise<void> {
    this.wantedRate = rate;
    for (const kept of this.stretched.keys())
      if (kept !== rate && kept !== this.holdRate) this.stretched.delete(kept);
    try {
      await this.prepare(rate);
    } catch (error) {
      if (isClosed(error)) return;
      throw error;
    }
    if (this.wantedRate !== rate || rate === this.rate) return;
    // Re-anchor the clock first, so it runs on from here at the new speed.
    const time = this.currentTime();
    this.offset = time;
    this.heard = time;
    this.startedAt = this.context?.currentTime ?? 0;
    this.rate = rate;
    if (this.playing) await this.play(time);
  }

  /**
   * Start playing at `from` (or where a seek moved it while this waited).
   * True once sound is scheduled; false when a later play, pause, seek or
   * dispose took over first, so the caller must not show it playing.
   */
  async play(from: number): Promise<boolean> {
    const context = this.context;
    const master = this.master;
    if (!context || !master) return false;
    const ticket = ++this.ticket;
    this.startFrom = from;
    // Safari mutes Web Audio under the iPhone's silent switch unless the page
    // declares it plays media.
    const session = (
      navigator as Navigator & { audioSession?: { type: string } }
    ).audioSession;
    if (session) session.type = "playback";
    // Resume inside the tap that asked for sound, before anything waits.
    const resumed = context.resume();
    resumed.catch(() => {
      // Reported below, when it is awaited.
    });
    // The speed may change while this waits; always start at the latest one.
    let rate = this.rate;
    let voices: AudioBuffer[] | null;
    try {
      voices = await this.prepare(rate);
      await resumed;
      while (ticket === this.ticket && rate !== this.rate) {
        rate = this.rate;
        voices = await this.prepare(rate);
      }
    } catch (error) {
      if (ticket !== this.ticket || isClosed(error)) return false;
      throw error;
    }
    if (ticket !== this.ticket) return false;
    from = this.startFrom;
    this.stopSources();
    this.startedAt = context.currentTime + START_DELAY;
    this.offset = from;
    this.heard = from;
    this.scheduledTo = from;
    this.playing = true;
    this.schedule(voices);
    return true;
  }

  /**
   * Schedule the sound from where the last call left off up to where the
   * narration has arrived, which for a whole narration is everything. At
   * normal speed unless given a re-timed narration, which is always whole.
   */
  private schedule(voices: AudioBuffer[] | null = null) {
    const context = this.context;
    const master = this.master;
    if (!context || !master || !this.playing) return;
    const { offset, rate } = this;
    const from = this.scheduledTo;
    const to = this.arrived();
    if (to <= from) return;
    // Video time to the context's clock.
    const at = (time: number) =>
      this.startedAt + Math.max(0, time - offset) / rate;
    // Too late to follow on: the film waited, so its clock moves on by that.
    const late = context.currentTime + START_DELAY - at(from);
    if (late > 0) this.startedAt += late;

    // Counted in whole samples, so that one copy of a clip stops exactly
    // where the longer copy after it goes on.
    const samples = (seconds: number) =>
      Math.round(seconds * context.sampleRate);
    const start = samples(this.startedAt) - samples(offset / rate);
    const when = (time: number) =>
      (start + samples(time / rate)) / context.sampleRate;
    this.artifact.voices.forEach((voice, index) => {
      const buffer = voices?.[index] ?? this.clips[index]?.buffer;
      if (!buffer) return;
      const begin = Math.max(from, voice.start);
      const end = voice.start + buffer.duration * rate;
      if (begin >= Math.min(end, to)) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      if (from > offset && this.clips[index]?.jumps) {
        const fade = context.createGain();
        fade.gain.setValueAtTime(0, when(begin));
        fade.gain.linearRampToValueAtTime(1, when(begin) + FADE_IN);
        source.connect(fade).connect(master);
      } else source.connect(master);
      source.start(
        when(begin),
        (samples(begin / rate) - samples(voice.start / rate)) /
          context.sampleRate,
      );
      if (to < end) source.stop(when(to));
      this.sources.add(source);
      // Lets go of a shorter copy once the longer one has taken over.
      source.onended = () => this.sources.delete(source);
    });

    for (const cue of this.cues) {
      const buffer = this.effects.get(cue.name);
      const first = from === offset ? from - 0.02 : from;
      if (!buffer || cue.t < first || cue.t >= to) continue;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = cue.rate ?? 1;
      const gain = context.createGain();
      gain.gain.value = sfxGain(cue.name, cue.gain);
      source.connect(gain).connect(master);
      source.start(at(cue.t));
      this.sources.add(source);
    }
    this.scheduledTo = to;
  }

  /**
   * Move the clock. Playing, it plays on from there; a play still waiting
   * starts there; paused, it moves without a sound.
   */
  seek(time: number) {
    if (this.playing)
      this.play(time).catch(() => {
        // The sound could not resume; the next play reports it.
      });
    else {
      this.offset = time;
      this.startFrom = time;
    }
  }

  pause(): number {
    this.ticket++;
    this.offset = this.currentTime();
    this.playing = false;
    this.stopSources();
    // Let the device's audio go while paused (iOS otherwise holds the audio
    // session, keeping other apps quiet and using battery). The next play
    // resumes it inside the tap. A shared context stays on for the next video.
    if (!this.shared)
      this.context?.suspend().catch(() => {
        // Closed already.
      });
    return this.offset;
  }

  dispose() {
    this.downloads.abort();
    this.ticket++;
    this.playing = false;
    this.stopSources();
    this.stretcher.dispose();
    this.stretched.clear();
    if (this.shared) this.master?.disconnect();
    else {
      if (this.context) this.context.onstatechange = null;
      void this.context?.close();
    }
    this.output = null;
    this.master = null;
    this.context = null;
  }

  private stopSources() {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
    }
    this.sources.clear();
  }
}
