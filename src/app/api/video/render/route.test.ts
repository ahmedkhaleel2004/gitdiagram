import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readVideoArtifact: vi.fn(),
  hasRender: vi.fn(),
  writeRender: vi.fn(),
  renderMp4InSegments: vi.fn(),
  remakePosterRemotely: vi.fn(),
  reserveRenderSlot: vi.fn(),
  tryVideoLock: vi.fn(),
  isTrustedVideoCaller: vi.fn(),
  refreshVideoPages: vi.fn(),
  refund: vi.fn(),
  release: vi.fn(),
  after: [] as Array<() => unknown>,
  openRun: vi.fn(),
  closeRun: vi.fn(async (_outcome: string) => undefined),
  reapOrphanedRuns: vi.fn(async () => 0),
  admitRenderAhead: vi.fn(),
  // A new one each test: the route remembers films that failed.
  film: "",
  markWanted: vi.fn(async (_film: string) => undefined),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({
  after: (task: () => unknown) => mocks.after.push(task),
}));
vi.mock("~/server/admin/live-events", () => ({
  emitLiveEvent: async () => undefined,
}));
vi.mock("~/server/explainer/config", () => ({
  isVideoExplainerEnabled: () => true,
}));
vi.mock("~/server/explainer/cache", () => ({
  refreshVideoPages: mocks.refreshVideoPages,
}));
vi.mock("~/server/explainer/limits", () => ({
  isTrustedVideoCaller: mocks.isTrustedVideoCaller,
  reserveRenderSlot: mocks.reserveRenderSlot,
  renderLimitMessage: () => "limit",
  tryVideoLock: mocks.tryVideoLock,
  renderLockName: () => "render:acme/widget",
}));
vi.mock("~/server/explainer/render-ahead", () => ({
  admitRenderAhead: mocks.admitRenderAhead,
  filmName: () => mocks.film,
  markWanted: mocks.markWanted,
  isSiteRequest: (request: Request) =>
    request.headers.get("authorization") === "Bearer cron",
  RENDER_LOCK_MS: 840_000,
}));
vi.mock("~/server/explainer/run-journal", () => ({
  openRun: mocks.openRun,
  reapOrphanedRuns: mocks.reapOrphanedRuns,
}));
vi.mock("~/server/explainer/segments", () => ({
  isStaleRender: (error: unknown) =>
    error instanceof Error && error.message === "stale",
  gaveWay: (error: unknown) =>
    error instanceof Error && error.message === "gave way",
  RENDER_TOTAL_DEADLINE_MS: 780_000,
  renderMp4InSegments: mocks.renderMp4InSegments,
  remakePosterRemotely: mocks.remakePosterRemotely,
}));
vi.mock("~/server/explainer/store", () => ({
  hasRender: mocks.hasRender,
  readVideoArtifact: mocks.readVideoArtifact,
  writeRender: mocks.writeRender,
}));

import { workInFlight } from "~/server/drain";
import { POST } from "./route";

const createdAt = "2026-09-24T08:06:45.297Z";
const artifact = {
  createdAt,
  repository: "acme/widget",
  meta: { owner: "acme", repo: "widget" },
};
const originalEnv = { ...process.env };

function request(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return new Request("https://gitdiagram.com/api/video/render", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://gitdiagram.com",
      "Sec-Fetch-Site": "same-origin",
      ...headers,
    },
    body: JSON.stringify({ username: "acme", repo: "widget", ...body }),
  });
}

beforeEach(() => {
  process.env = { ...originalEnv, NODE_ENV: "production" };
  mocks.after.length = 0;
  mocks.film = crypto.randomUUID();
  mocks.readVideoArtifact.mockResolvedValue(artifact);
  mocks.hasRender.mockResolvedValue(false);
  mocks.isTrustedVideoCaller.mockReturnValue(false);
  mocks.tryVideoLock.mockResolvedValue(mocks.release);
  mocks.reserveRenderSlot.mockResolvedValue({
    ok: true,
    refund: mocks.refund,
    keys: ["render:all", "render:who", "render:net"],
  });
  mocks.openRun.mockReturnValue({ alsoRefund: vi.fn(), close: mocks.closeRun });
  mocks.renderMp4InSegments.mockResolvedValue(Buffer.from("mp4"));
  mocks.writeRender.mockResolvedValue(undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  process.env = { ...originalEnv };
  vi.clearAllMocks();
});

describe("POST /api/video/render", () => {
  it("tells a viewer with an older version open to reload, spending nothing", async () => {
    const response = await POST(
      request({ format: "landscape", v: "2026-09-01T00:00:00.000Z" }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ stale: true });
    expect(mocks.reserveRenderSlot).not.toHaveBeenCalled();
    expect(mocks.tryVideoLock).not.toHaveBeenCalled();
  });

  it("renders and stores the MP4 of the version the viewer has open", async () => {
    const response = await POST(request({ format: "landscape", v: createdAt }));
    expect(await response.text()).toContain('"status":"complete"');
    expect(mocks.writeRender).toHaveBeenCalledWith(
      artifact,
      "landscape.mp4",
      Buffer.from("mp4"),
    );
    expect(mocks.release).toHaveBeenCalled();
    // Written down with what to give back if this server is killed mid-way,
    // and crossed out when it ends.
    expect(mocks.reapOrphanedRuns).toHaveBeenCalled();
    expect(mocks.openRun).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "render",
        repository: "acme/widget",
        format: "landscape",
        refund: ["render:all", "render:who", "render:net"],
      }),
    );
    expect(mocks.closeRun).toHaveBeenCalledWith("complete", undefined);
  });

  it("serves an MP4 another render stored while it waited for the lock", async () => {
    mocks.hasRender.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const response = await POST(request({ format: "vertical", v: createdAt }));
    expect(await response.text()).toContain('"status":"complete"');
    expect(mocks.reserveRenderSlot).not.toHaveBeenCalled();
    expect(mocks.renderMp4InSegments).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalled();
    expect(mocks.openRun).not.toHaveBeenCalled();
  });

  it("drops an MP4 whose video was regenerated while it rendered", async () => {
    mocks.readVideoArtifact
      .mockResolvedValueOnce(artifact)
      .mockResolvedValueOnce({
        ...artifact,
        createdAt: "2026-09-25T00:00:00.000Z",
      });
    const response = await POST(request({ format: "landscape", v: createdAt }));
    expect(await response.text()).toContain("Reload the page");
    expect(mocks.writeRender).not.toHaveBeenCalled();
    expect(mocks.refund).toHaveBeenCalled();
  });

  it("tells the viewer to reload when a segment finds the video replaced", async () => {
    mocks.renderMp4InSegments.mockImplementation(
      async ({ onStarted }: { onStarted: () => void }) => {
        onStarted();
        throw new Error("stale");
      },
    );
    const response = await POST(request({ format: "landscape", v: createdAt }));
    const text = await response.text();
    expect(text).toContain("Reload the page");
    expect(text).not.toContain("could not be made");
    expect(mocks.refund).toHaveBeenCalled();
  });

  it("gives the budget back for a render that failed before any segment ran", async () => {
    mocks.renderMp4InSegments.mockRejectedValue(new Error("no secret"));
    const response = await POST(request({ format: "landscape", v: createdAt }));
    expect(await response.text()).toContain("could not be made");
    expect(mocks.refund).toHaveBeenCalled();
  });

  it("keeps the budget spent once segments ran, even if storing fails", async () => {
    mocks.renderMp4InSegments.mockImplementation(
      async ({ onStarted }: { onStarted: () => void }) => {
        onStarted();
        return Buffer.from("mp4");
      },
    );
    mocks.writeRender.mockRejectedValueOnce(new Error("R2 down"));
    const response = await POST(request({ format: "landscape", v: createdAt }));
    expect(await response.text()).toContain("could not be made");
    expect(mocks.refund).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalled();
  });

  it("gives the render one deadline and calls itself back over loopback in a container", async () => {
    Object.assign(process.env, { PORT: "3000" });
    delete process.env.VERCEL;
    delete process.env.VIDEO_INTERNAL_ORIGIN;
    await (await POST(request({ format: "landscape", v: createdAt }))).text();
    const params = mocks.renderMp4InSegments.mock.calls[0]![0] as {
      origin: string;
      signal: AbortSignal;
    };
    expect(params.origin).toBe("http://127.0.0.1:3000");
    expect(params.signal).toBeInstanceOf(AbortSignal);
  });

  it("logs why a download could not be started", async () => {
    mocks.reserveRenderSlot.mockRejectedValue(new Error("redis timed out"));
    const response = await POST(request({ format: "landscape", v: createdAt }));
    expect(response.status).toBe(503);
    expect(mocks.release).toHaveBeenCalled();
    const logged = vi.mocked(console.error).mock.calls.join("\n");
    expect(logged).toContain("video.render.admission_failed");
    expect(logged).toContain("redis timed out");
  });

  it("remakes a poster on a render instance and refreshes its pages", async () => {
    mocks.isTrustedVideoCaller.mockReturnValue(true);
    mocks.remakePosterRemotely.mockResolvedValue(true);
    const response = await POST(request({ format: "poster" }));
    expect(await response.text()).toContain('"status":"complete"');
    expect(mocks.refreshVideoPages).toHaveBeenCalledWith("acme", "widget");
  });
});

describe("refreshing the watch page after a render", () => {
  /** The work after() was given, run as Next does once the answer is out. */
  const afterwards = () => Promise.all(mocks.after.map((task) => task()));

  it("tells the site about a new landscape MP4, and the job waits for it", async () => {
    let told = () => {};
    mocks.refreshVideoPages.mockReturnValueOnce(
      new Promise<void>((resolve) => (told = resolve)),
    );
    const before = workInFlight();
    const response = await POST(request({ format: "landscape", v: createdAt }));
    // The viewer has the whole answer while the site has not been told yet.
    expect(await response.text()).toContain('"status":"complete"');
    expect(mocks.release).toHaveBeenCalled();

    const done = afterwards();
    await vi.waitFor(() =>
      expect(mocks.refreshVideoPages).toHaveBeenCalledWith("acme", "widget"),
    );
    // A container told to stop now stays up (drain.ts).
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(workInFlight()).toBe(before + 1);
    told();
    await done;
    expect(workInFlight()).toBe(before);
  });

  it("leaves the page alone for a vertical MP4, which it does not show", async () => {
    const response = await POST(request({ format: "vertical", v: createdAt }));
    expect(await response.text()).toContain('"status":"complete"');
    await afterwards();
    expect(mocks.writeRender).toHaveBeenCalled();
    expect(mocks.refreshVideoPages).not.toHaveBeenCalled();
  });

  it("leaves the page alone when the MP4 was not stored", async () => {
    const before = workInFlight();
    mocks.writeRender.mockRejectedValueOnce(new Error("R2 down"));
    const response = await POST(request({ format: "landscape", v: createdAt }));
    expect(await response.text()).toContain("could not be made");
    await afterwards();
    expect(mocks.refreshVideoPages).not.toHaveBeenCalled();
    expect(workInFlight()).toBe(before);
  });
});

describe("an MP4 made before anyone asked for it", () => {
  type RenderParams = {
    ahead: () => boolean;
    onStarted: () => void;
    onProgress: (progress: { fraction: number; step: string }) => void;
  };
  /** Renders wait here until a test ends them. */
  let renders: Array<{
    params: RenderParams;
    finish: (mp4: Buffer) => void;
    fail: (error: Error) => void;
  }>;
  const ahead = () =>
    POST(
      request(
        { format: "landscape", v: createdAt, ahead: true },
        { Authorization: "Bearer cron" },
      ),
    );
  const press = () => POST(request({ format: "landscape", v: createdAt }));
  const settled = () => Promise.all(mocks.after.map((task) => task()));
  const logged = (event: string) =>
    [console.info, console.warn, console.error].flatMap((log) =>
      vi
        .mocked(log)
        .mock.calls.filter(([line]) =>
          String(line).includes(`"event":"${event}"`),
        ),
    ).length;

  beforeEach(() => {
    renders = [];
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.admitRenderAhead.mockResolvedValue({
      ok: true,
      release: mocks.release,
    });
    mocks.renderMp4InSegments.mockImplementation(
      (params: RenderParams) =>
        new Promise<Buffer>((finish, fail) => {
          params.onStarted();
          renders.push({ params, finish, fail });
        }),
    );
  });

  it("is only started by the site itself", async () => {
    const response = await POST(
      request({ format: "landscape", v: createdAt, ahead: true }),
    );
    expect(response.status).toBe(403);
    expect(mocks.admitRenderAhead).not.toHaveBeenCalled();
  });

  it("answers at once, is stored like any other and uses up nobody's downloads", async () => {
    const response = await ahead();
    expect(response.status).toBe(202);
    expect(renders[0]!.params.ahead()).toBe(true);
    renders[0]!.finish(Buffer.from("mp4"));
    await settled();
    expect(mocks.writeRender).toHaveBeenCalledTimes(1);
    expect(mocks.reserveRenderSlot).not.toHaveBeenCalled();
    expect(mocks.openRun).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "render", refund: [] }),
    );
    expect(mocks.closeRun).toHaveBeenCalledWith("complete", undefined);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.refreshVideoPages).toHaveBeenCalledWith("acme", "widget");
  });

  it("says why it was not started, once, and renders nothing", async () => {
    mocks.admitRenderAhead.mockResolvedValue({ ok: false, reason: "busy" });
    expect(await (await ahead()).json()).toMatchObject({ started: false });
    mocks.admitRenderAhead.mockRejectedValue(new Error("Redis down"));
    expect(await (await ahead()).json()).toMatchObject({ started: false });
    expect(renders).toHaveLength(0);
    expect(logged("video.render.ahead_skipped")).toBe(2);
    expect(mocks.openRun).not.toHaveBeenCalled();
  });

  it("shows its progress to whoever presses, who from then on is waited for", async () => {
    await ahead();
    renders[0]!.params.onProgress({ fraction: 0.4, step: "rendering" });
    // One viewer's connection drops; the page asks again and finds it.
    await (await press()).body!.cancel();
    const viewer = await press();
    expect(renders[0]!.params.ahead()).toBe(false);
    expect(mocks.markWanted).toHaveBeenCalledTimes(1);
    renders[0]!.finish(Buffer.from("mp4"));
    const text = await viewer.text();
    expect(text).toContain('"progress":0.4');
    expect(text).toContain('"status":"complete"');
    expect(renders).toHaveLength(1);
    expect(mocks.reserveRenderSlot).not.toHaveBeenCalled();
    await settled();
  });

  it("gives way with one line, and the next press makes the MP4 itself", async () => {
    await ahead();
    renders[0]!.fail(new Error("gave way"));
    await settled();
    expect(logged("video.render.gave_way")).toBe(1);
    expect(logged("video.render.failed")).toBe(0);
    expect(mocks.closeRun).toHaveBeenCalledWith("stopped", undefined);
    expect(mocks.release).toHaveBeenCalledTimes(1);

    const viewer = await press();
    expect(mocks.reserveRenderSlot).toHaveBeenCalledTimes(1);
    renders[1]!.finish(Buffer.from("mp4"));
    expect(await viewer.text()).toContain('"status":"complete"');
  });

  it("logs a failure once and is not tried again by itself", async () => {
    await ahead();
    renders[0]!.fail(new Error("Chromium died"));
    await settled();
    expect(renders).toHaveLength(1);
    expect(logged("video.render.failed")).toBe(1);
    expect(mocks.closeRun).toHaveBeenCalledWith("error", "Chromium died");
  });

  it("lets a follower of a failed render ask again, and tells everyone the second time", async () => {
    const first = await press();
    const follower = await press();
    expect(renders).toHaveLength(1);
    renders[0]!.fail(new Error("Chromium died"));
    expect(await first.text()).toContain("could not be made");
    // Closed with no ending, which the page answers by asking again.
    expect(await follower.text()).not.toContain('"status":"error"');
    await settled();

    const again = await press();
    const another = await press();
    expect(renders).toHaveLength(2);
    expect(mocks.reserveRenderSlot).toHaveBeenCalledTimes(2);
    renders[1]!.fail(new Error("Chromium died"));
    for (const response of [again, another])
      expect(await response.text()).toContain("could not be made");
    await settled();
  });

  it("starts over at once for a viewer following it as it gave way", async () => {
    await ahead();
    const viewer = await press();
    renders[0]!.fail(new Error("gave way"));
    await vi.waitFor(() => expect(renders).toHaveLength(2));
    renders[1]!.finish(Buffer.from("mp4"));
    expect(await viewer.text()).toContain('"status":"complete"');
    await settled();
  });

  it("starts over once for a viewer following it as it failed, then says so", async () => {
    await ahead();
    const viewer = await press();
    renders[0]!.fail(new Error("Chromium died"));
    await vi.waitFor(() => expect(renders).toHaveLength(2));
    renders[1]!.fail(new Error("Chromium died"));
    expect(await viewer.text()).toContain("could not be made");
    expect(renders).toHaveLength(2);
    await settled();
  });
});
