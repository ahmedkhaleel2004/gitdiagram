import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Segments from "~/server/explainer/segments";
import { SEGMENT_AHEAD_HEADER as ROUTER_AHEAD_HEADER } from "../../../../../../workers/render/src/router";

const mocks = vi.hoisted(() => ({
  renderVideoSegment: vi.fn(),
  storePoster: vi.fn(async () => true),
  isWanted: vi.fn(async (_film: string) => false),
}));

vi.mock("server-only", () => ({}));
vi.mock("~/server/explainer/config", () => ({
  isVideoExplainerEnabled: () => true,
}));
vi.mock("~/server/explainer/posters", () => ({
  storePoster: mocks.storePoster,
}));
vi.mock("~/server/explainer/render-ahead", () => ({
  filmName: (video: { repo: string }) => video.repo,
  isWanted: mocks.isWanted,
}));
vi.mock("~/server/explainer/render", () => ({
  renderHostStats: async () => ({}),
  renderVideoSegment: mocks.renderVideoSegment,
}));
vi.mock("~/server/explainer/store", () => ({
  readVideoArtifact: async () => ({ createdAt }),
}));
vi.mock("~/server/explainer/segments", async (importOriginal) => ({
  ...(await importOriginal<typeof Segments>()),
  verifySegmentJob: () => true,
}));

import {
  SEGMENT_AHEAD_HEADER,
  SEGMENT_BUSY_HEADER,
} from "~/server/explainer/segments";
import { videoSegmentsRunning } from "~/server/render-load";
import { POST } from "./route";

const createdAt = "2026-09-24T08:06:45.297Z";
type Finish = () => void;
let finish: Finish[] = [];

function segment(repo: string, { ahead = false, format = "landscape" } = {}) {
  return POST(
    new Request("https://gitdiagram.com/api/video/render/segment", {
      method: "POST",
      headers: ahead ? { [SEGMENT_AHEAD_HEADER]: "1" } : {},
      body: JSON.stringify({
        username: "acme",
        repo,
        v: createdAt,
        format,
        from: 0,
        to: 150,
        exp: Date.now() + 60_000,
      }),
    }),
  );
}

const isBusy = (response: Response) =>
  response.status === 503 && response.headers.has(SEGMENT_BUSY_HEADER);

beforeEach(() => {
  finish = [];
  vi.stubEnv("VIDEO_SEGMENT_CONCURRENCY", "2");
  mocks.renderVideoSegment.mockImplementation(
    ({ signal }: { signal: AbortSignal }) =>
      new Promise((resolve, reject) => {
        finish.push(() => resolve(Buffer.from("mp4")));
        signal.addEventListener("abort", () => reject(signal.reason as Error));
      }),
  );
});

/** Ends what still renders, so the next test starts on an idle instance. */
async function idle(...running: Response[]) {
  for (const end of finish) end();
  await Promise.all(running.map((response) => response.text()));
}

describe("a segment nobody is waiting for", () => {
  it("is marked the way the router looks for", () => {
    expect(SEGMENT_AHEAD_HEADER).toBe(ROUTER_AHEAD_HEADER);
  });

  it("leaves the instance to a visitor's film the moment one arrives", async () => {
    const first = await segment("early", { ahead: true });
    const second = await segment("early", { ahead: true });
    const visitors = [await segment("asked"), await segment("asked")];
    expect(visitors.map((response) => response.status)).toEqual([200, 200]);
    for (const response of [first, second])
      expect(await response.text()).toContain('{"type":"yielded","to":"film"}');
    expect(isBusy(await segment("asked"))).toBe(true);
    await idle(...visitors);
  });

  it("takes only a free place, never a visitor's", async () => {
    const visitors = [await segment("asked"), await segment("asked")];
    expect(isBusy(await segment("early", { ahead: true }))).toBe(true);
    await idle(...visitors);
  });

  it("keeps its place when its own film is asked for", async () => {
    const early = await segment("early", { ahead: true });
    const own = await segment("early");
    for (const end of finish) end();
    for (const response of [early, own])
      expect(await response.text()).toContain('"type":"done"');
  });

  it("keeps its place against another film once a viewer waits for it", async () => {
    mocks.isWanted.mockImplementation(async (film) => film === "early");
    const early = await segment("early", { ahead: true });
    const asked = await segment("asked");
    mocks.isWanted.mockImplementation(async () => false);
    for (const end of finish) end();
    for (const response of [early, asked])
      expect(await response.text()).toContain('"type":"done"');
  });

  it("gives a poster one place, and only on a full instance", async () => {
    const first = await segment("early", { ahead: true });
    expect((await segment("new", { format: "poster" })).status).toBe(200);
    const second = await segment("early", { ahead: true });
    expect((await segment("new", { format: "poster" })).status).toBe(200);
    expect(await first.text()).toContain('{"type":"yielded","to":"poster"}');
    finish[1]!();
    expect(await second.text()).toContain('"type":"done"');
  });

  it("does not turn diagram layouts away, as a visitor's film does", async () => {
    const early = await segment("early", { ahead: true });
    expect(videoSegmentsRunning()).toBe(0);
    await idle(early);
    const asked = await segment("asked");
    expect(videoSegmentsRunning()).toBe(1);
    await idle(asked);
    expect(videoSegmentsRunning()).toBe(0);
  });
});
