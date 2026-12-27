import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ExplainerPlayer } from "~/components/explainer/explainer-player";
import fixture from "~/features/explainer/__fixtures__/gitdiagram-video.json";
import type { VideoArtifact } from "~/features/explainer/types";

const mixers = vi.hoisted(
  () =>
    [] as Array<{
      onInterrupted: (() => void) | null;
      onLost: (() => void) | null;
      isPlaying: boolean;
      isWaiting: boolean;
      whole: Promise<void>;
      finish: () => void;
      unlock: ReturnType<typeof vi.fn>;
      play: ReturnType<typeof vi.fn>;
      pause: ReturnType<typeof vi.fn>;
      prewarm: ReturnType<typeof vi.fn>;
      seek: ReturnType<typeof vi.fn>;
      setVolume: ReturnType<typeof vi.fn>;
      dispose: ReturnType<typeof vi.fn>;
    }>,
);

vi.mock("~/features/explainer/audio-mixer", () => ({
  ExplainerAudio: class {
    onInterrupted: (() => void) | null = null;
    onLost: (() => void) | null = null;
    isPlaying = false;
    isWaiting = false;
    speed = 1;
    whole = Promise.resolve();
    finish = () => {};
    unlock = vi.fn(async () => {});
    constructor() {
      mixers.push(this);
    }
    load() {
      return new Promise<void>((resolve) => (this.finish = resolve));
    }
    play = vi.fn(async () => {
      this.isPlaying = true;
      return true;
    });
    pause = vi.fn(() => {
      this.isPlaying = false;
      return 0;
    });
    setRate = vi.fn(async (rate: number) => {
      await this.whole;
      this.speed = rate;
    });
    setVolume = vi.fn();
    prewarm = vi.fn();
    seek = vi.fn();
    currentTime = () => 0;
    dispose = vi.fn();
  },
}));

const artifact = fixture as unknown as VideoArtifact;

function renderPlayer() {
  const handle = React.createRef<{ playFrom: (time: number) => void }>();
  const view = render(<ExplainerPlayer artifact={artifact} handle={handle} />);
  const frame = view.container.querySelector("iframe")!;
  const stage = frame.contentWindow!;
  const posted = vi.spyOn(stage, "postMessage");
  const fromStage = (data: unknown) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data,
          origin: window.location.origin,
          source: stage,
        }),
      );
    });
  return { posted, fromStage, view, frame, handle };
}

/** A player whose stage and narration have loaded. */
async function readyPlayer() {
  const player = renderPlayer();
  player.fromStage({ type: "stage-ready" });
  player.fromStage({ type: "ready", duration: 20, sfx: [] });
  await act(async () => mixers[0]!.finish());
  return { ...player, mixer: mixers[0]! };
}

async function press(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

beforeEach(() => {
  window.localStorage.removeItem("gitdiagram.video.volume");
  window.localStorage.removeItem("gitdiagram.video.captions");
  mixers.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ExplainerPlayer", () => {
  it("unlocks on an early tap and starts once at the last scene requested", async () => {
    const { fromStage, handle } = renderPlayer();
    await press("Play explainer");
    const mixer = mixers[0]!;
    expect(mixer.unlock).toHaveBeenCalledOnce();
    fromStage({ type: "ready", duration: 20, sfx: [] });
    act(() => handle.current!.playFrom(9));
    expect(mixer.play).not.toHaveBeenCalled();
    await act(async () => mixer.finish());
    expect(mixer.play).toHaveBeenCalledExactlyOnceWith(9);
  });

  it.each(["cancel", "timeout", "hidden"])(
    "drops a queued play on %s",
    async (reason) => {
      const { fromStage } = renderPlayer();
      fromStage({ type: "ready", duration: 20, sfx: [] });
      await press("Play");
      if (reason === "timeout") act(() => vi.advanceTimersByTime(20_000));
      else if (reason === "hidden") {
        const hidden = vi
          .spyOn(document, "hidden", "get")
          .mockReturnValue(true);
        fireEvent(document, new Event("visibilitychange"));
        hidden.mockRestore();
      } else await press("Cancel playback");
      await act(async () => mixers[0]!.finish());
      expect(mixers[0]!.play).not.toHaveBeenCalled();
    },
  );
  it("remembers captions turned off and the volume", async () => {
    renderPlayer();
    await press("Hide captions");
    fireEvent.change(screen.getByRole("slider", { name: "Volume" }), {
      target: { value: "40" },
    });
    expect(window.localStorage.getItem("gitdiagram.video.captions")).toBe("0");
    expect(window.localStorage.getItem("gitdiagram.video.volume")).toBe("40");
    cleanup();
    renderPlayer();
    expect(screen.getByRole("button", { name: "Show captions" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Volume" })).toHaveProperty(
      "value",
      "40",
    );
  });

  it("works with storage blocked and keeps the stage's captions in step", () => {
    const blocked = () => {
      throw new DOMException("Blocked", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    const { posted, fromStage } = renderPlayer();
    fromStage({ type: "stage-ready" });
    // Captions off while the stage is still building...
    fireEvent.click(screen.getByRole("button", { name: "Hide captions" }));
    expect(screen.getByRole("button", { name: "Show captions" })).toBeTruthy();
    // ...reach the stage once it is ready.
    posted.mockClear();
    fromStage({ type: "ready", duration: 20, sfx: [] });
    expect(posted).toHaveBeenCalledWith(
      { type: "captions", on: false },
      window.location.origin,
    );
  });

  it("clears the timeout message when the narration arrives late", async () => {
    const { fromStage } = renderPlayer();
    fromStage({ type: "stage-ready" });
    fromStage({ type: "ready", duration: 20, sfx: [] });
    act(() => vi.advanceTimersByTime(20_000));
    expect(screen.getByRole("alert").textContent).toContain(
      "The narration took too long to load.",
    );
    await act(async () => mixers[0]!.finish());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Play" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("says it is loading while the film waits for more narration", async () => {
    const { mixer } = await readyPlayer();
    await press("Play");
    mixer.isWaiting = true;
    act(() => vi.advanceTimersByTime(50));
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    mixer.isWaiting = false;
    act(() => vi.advanceTimersByTime(50));
    expect(screen.queryByText("Loading…")).toBeNull();
    mixer.isWaiting = true;
    act(() => vi.advanceTimersByTime(50));
    await press("Pause");
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("shows a speed as waiting until the film plays at it", async () => {
    const { mixer } = await readyPlayer();
    let arrive = () => {};
    mixer.whole = new Promise((resolve) => (arrive = resolve));
    await press("Playback speed 1×, change");
    const waiting = screen.getByRole("button", {
      name: "Playback speed 1.25× once it has loaded, change",
    });
    expect(waiting.hasAttribute("data-waiting")).toBe(true);
    await act(async () => arrive());
    const heard = screen.getByRole("button", {
      name: "Playback speed 1.25×, change",
    });
    expect(heard.hasAttribute("data-waiting")).toBe(false);
  });

  it("stops with a plain error when the rest of the narration is lost", async () => {
    const { mixer } = await readyPlayer();
    await press("Play");
    act(() => mixer.onLost!());
    expect(mixer.pause).toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      "The narration could not be loaded.",
    );
    await press("Try again");
    expect(mixers).toHaveLength(2);
  });

  it("mutes and unmutes the sound from the bar without pausing", async () => {
    const { mixer } = await readyPlayer();
    expect(mixer.setVolume).toHaveBeenLastCalledWith(0.7);
    await press("Play");
    await press("Mute");
    expect(mixer.setVolume).toHaveBeenLastCalledWith(0);
    expect(
      screen
        .getByRole("button", { name: "Unmute" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    await press("Unmute");
    expect(mixer.setVolume).toHaveBeenLastCalledWith(0.7);
  });

  it("adjusts both before loading and during playback, keeping the last audible level", async () => {
    const { fromStage, view } = renderPlayer();
    const slider = screen.getByRole("slider", { name: "Volume" });
    const adjust = (value: number) =>
      fireEvent.change(slider, { target: { value } });
    adjust(40);
    fromStage({ type: "ready", duration: 20, sfx: [] });
    const mixer = mixers[0]!;
    expect(mixer.setVolume).toHaveBeenLastCalledWith(0.4);
    await act(async () => mixer.finish());
    await press("Play");
    adjust(0);
    expect(mixer.setVolume).toHaveBeenLastCalledWith(0);
    await press("Unmute");
    expect(mixer.setVolume).toHaveBeenLastCalledWith(0.4);
    await press("Mute");
    adjust(65);
    expect(mixer.setVolume).toHaveBeenLastCalledWith(0.65);
    expect(mixer.pause).not.toHaveBeenCalled();
    expect(mixer.play).toHaveBeenCalledOnce();
    view.unmount();
    renderPlayer();
    expect(
      screen
        .getByRole("slider", { name: "Volume" })
        .getAttribute("aria-valuetext"),
    ).toBe("65%");
  });

  it("shows the video paused when the system stops the sound", async () => {
    const { fromStage } = renderPlayer();
    fromStage({ type: "stage-ready" });
    fromStage({ type: "ready", duration: 20, sfx: [] });
    await act(async () => mixers[0]!.finish());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
    });
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    act(() => {
      mixers[0]!.isPlaying = false;
      mixers[0]!.onInterrupted?.();
    });
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  });

  it("stays paused when a pause lands while a seek is still starting", async () => {
    const { mixer } = await readyPlayer();
    await press("Play");
    let release = (_started: boolean) => {};
    mixer.play.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (release = resolve)),
    );
    // Seeking while playing restarts the sound; it is still preparing...
    fireEvent.change(screen.getByRole("slider", { name: "Seek" }), {
      target: { value: "8" },
    });
    // ...when the viewer pauses, so the mixer reports it never started.
    await press("Pause");
    await act(async () => release(false));
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  });

  it("stays paused when the sound cannot start", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { mixer } = await readyPlayer();
    mixer.play.mockRejectedValueOnce(new Error("not allowed"));
    await press("Play");
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    expect(error).toHaveBeenCalled();
  });

  it("moves five seconds per arrow key and reads the time out", async () => {
    const { mixer } = await readyPlayer();
    const slider = screen.getByRole("slider", { name: "Seek" });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(mixer.seek).toHaveBeenLastCalledWith(5);
    expect(slider.getAttribute("aria-valuetext")).toMatch(/^0:05 of \d+:\d\d$/);
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(mixer.seek).toHaveBeenLastCalledWith(0);
  });

  it("stretches for a hold only once someone presses a side", async () => {
    const { mixer } = await readyPlayer();
    act(() => vi.advanceTimersByTime(2_000));
    expect(mixer.prewarm).not.toHaveBeenCalled();
    await press("Play");
    const side = document.querySelector("[data-side='end']")!;
    fireEvent.pointerDown(side, { isPrimary: true, button: 0 });
    expect(mixer.prewarm).toHaveBeenCalledWith(2);
  });

  it("toggles from the keyboard after a hold released off the player", async () => {
    const { mixer } = await readyPlayer();
    await press("Play");
    const surface = screen.getByRole("button", { name: "Pause explainer" });
    const side = document.querySelector("[data-side='start']")!;
    fireEvent.pointerDown(side, { isPrimary: true, button: 0 });
    act(() => vi.advanceTimersByTime(400));
    fireEvent.pointerLeave(surface);
    // Enter or Space: a click with no detail.
    await act(async () => {
      fireEvent.click(surface, { detail: 0 });
    });
    expect(mixer.pause).toHaveBeenCalled();
  });

  it("does not pause on the click that ends a hold", async () => {
    const { mixer } = await readyPlayer();
    await press("Play");
    const surface = screen.getByRole("button", { name: "Pause explainer" });
    const side = document.querySelector("[data-side='start']")!;
    fireEvent.pointerDown(side, { isPrimary: true, button: 0 });
    act(() => vi.advanceTimersByTime(400));
    fireEvent.pointerUp(surface);
    fireEvent.click(surface, { detail: 1 });
    expect(mixer.pause).not.toHaveBeenCalled();
  });

  it("keeps the rest of the page out of reach in full window", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      await readyPlayer();
      await press("Full screen");
      expect(outside.hasAttribute("inert")).toBe(true);
      expect(
        screen.getByRole("button", { name: "Exit full screen" }),
      ).toBeTruthy();
      act(() => {
        fireEvent.keyDown(window, { key: "Escape" });
      });
      expect(outside.hasAttribute("inert")).toBe(false);
    } finally {
      outside.remove();
    }
  });

  it("floats its keys out of the way full window, and a touch only brings them back", async () => {
    const { mixer, view } = await readyPlayer();
    await press("Full screen");
    await press("Play");
    const shell = view.container.firstElementChild as HTMLElement;
    // jsdom has no layout: a 0px-tall window counts as a short one.
    expect(shell.dataset.idle).toBeUndefined();
    act(() => vi.advanceTimersByTime(3000));
    expect(shell.dataset.idle).toBe("true");
    const surface = screen.getByRole("button", { name: "Pause explainer" });
    fireEvent.pointerDown(surface, { pointerType: "touch", button: 0 });
    fireEvent.pointerUp(surface, { pointerType: "touch" });
    fireEvent.click(surface, { detail: 1 });
    expect(shell.dataset.idle).toBeUndefined();
    expect(mixer.pause).not.toHaveBeenCalled();
    // With the keys showing, a tap pauses as ever.
    fireEvent.click(surface, { detail: 1 });
    expect(mixer.pause).toHaveBeenCalled();
  });

  it("keeps its keys off the captions through a 2x hold full window", async () => {
    const { mixer, view } = await readyPlayer();
    await press("Full screen");
    await press("Play");
    const shell = view.container.firstElementChild as HTMLElement;
    const surface = screen.getByRole("button", { name: "Pause explainer" });
    const side = document.querySelector("[data-side='end']")!;
    // Keys showing: a hold puts them away.
    expect(shell.dataset.idle).toBeUndefined();
    fireEvent.pointerDown(side, {
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    });
    act(() => vi.advanceTimersByTime(400));
    expect(shell.dataset.idle).toBe("true");
    fireEvent.pointerMove(side, { pointerType: "touch" });
    expect(shell.dataset.idle).toBe("true");
    fireEvent.pointerUp(surface, { pointerType: "touch" });
    fireEvent.click(surface, { detail: 1 });
    expect(shell.dataset.idle).toBe("true");
    // Keys hidden: a hold never flashes them up.
    fireEvent.pointerDown(side, {
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    });
    expect(shell.dataset.idle).toBe("true");
    act(() => vi.advanceTimersByTime(400));
    fireEvent.pointerUp(surface, { pointerType: "touch" });
    fireEvent.click(surface, { detail: 1 });
    expect(shell.dataset.idle).toBe("true");
    // A tap on a side still brings them back, and doesn't pause.
    fireEvent.pointerDown(side, {
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    });
    fireEvent.pointerUp(surface, { pointerType: "touch" });
    fireEvent.click(surface, { detail: 1 });
    expect(shell.dataset.idle).toBeUndefined();
    expect(mixer.pause).not.toHaveBeenCalled();
  });

  it("keeps the same stage and sound for the same video", async () => {
    const { view, frame, mixer } = await readyPlayer();
    view.rerender(
      <ExplainerPlayer
        artifact={{ ...artifact, meta: { ...artifact.meta } }}
      />,
    );
    expect(mixer.dispose).not.toHaveBeenCalled();
    expect(view.container.querySelector("iframe")).toBe(frame);
    expect(mixers).toHaveLength(1);
  });
});
