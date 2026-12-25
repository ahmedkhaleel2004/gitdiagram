import { afterEach, describe, expect, it, vi } from "vitest";
import { forwardToRender, type RenderEnv } from "./container";
import {
  SEGMENT_AHEAD_HEADER,
  SEGMENT_BUSY_HEADER,
  SEGMENT_PATH,
  SEGMENT_WAITED_HEADER,
  segmentSignature,
} from "./router";

const dispatch = vi.hoisted(() => vi.fn<(name: string) => Response>());
vi.mock("@cloudflare/containers", () => ({
  Container: class {},
  getContainer: (_namespace: unknown, name: string) => ({
    fetch: () => dispatch(name),
  }),
}));

const env = {
  RENDER_POOL_SIZE: "2",
  RENDER_POOL_OVERFLOW: "2",
  CACHE_KEY_SECRET: "test",
} as RenderEnv;

const busy = () =>
  new Response("busy", {
    status: 503,
    headers: { [SEGMENT_BUSY_HEADER]: "1", "Retry-After": "1" },
  });

async function segment(waited = 0, signal?: AbortSignal, ahead = false) {
  const job = {
    username: "owner",
    repo: "repo",
    format: "landscape",
    v: "1",
    from: 0,
    to: 150,
    exp: Date.now() + 60_000,
  };
  return new Request("https://gitdiagram.com" + SEGMENT_PATH, {
    method: "POST",
    body: JSON.stringify(job),
    headers: {
      "X-Video-Segment": await segmentSignature(job, env.CACHE_KEY_SECRET),
      [SEGMENT_WAITED_HEADER]: String(waited),
      ...(ahead ? { [SEGMENT_AHEAD_HEADER]: "1" } : {}),
    },
    signal,
  });
}

afterEach(() => {
  dispatch.mockReset();
  vi.useRealTimers();
});

describe("segment routing", () => {
  it("waits once on a full pool and takes a freed slot before waking overflow", async () => {
    vi.useFakeTimers();
    dispatch
      .mockImplementationOnce(busy)
      .mockImplementationOnce(busy)
      .mockImplementation(() => new Response("accepted"));
    const answer = forwardToRender(await segment(), env);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await (await answer).text()).toBe("accepted");
    expect(dispatch.mock.calls.flat()).toEqual([
      "render-0",
      "render-1",
      "render-0",
    ]);
  });

  it("uses overflow on the same request when regular slots stay busy", async () => {
    dispatch.mockImplementation((name) =>
      name === "render-2" ? new Response("accepted") : busy(),
    );
    const answer = await forwardToRender(await segment(), env);
    expect(answer.headers.get("X-Render-Instance")).toBe("2");
    expect(dispatch.mock.calls.flat()).toEqual([
      "render-0",
      "render-1",
      "render-0",
      "render-1",
      "render-2",
    ]);
  });

  it("checks regular slots after a slow overflow refusal before another cold start", async () => {
    vi.useFakeTimers();
    dispatch
      .mockImplementationOnce(busy)
      .mockImplementationOnce(busy)
      .mockImplementationOnce(() => {
        vi.advanceTimersByTime(16_000);
        return new Response(null, { status: 503 });
      })
      .mockImplementation(() => new Response("accepted"));
    const answer = await forwardToRender(await segment(1), env);
    expect(answer.headers.get("X-Render-Instance")).toBe("0");
    expect(dispatch.mock.calls.flat()).toEqual([
      "render-0",
      "render-1",
      "render-2",
      "render-0",
    ]);
  });

  it("stops dispatching if the caller leaves during backoff", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    dispatch.mockImplementation(busy);
    const answer = forwardToRender(await segment(0, controller.signal), env);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    controller.abort();
    const rejection = expect(answer).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(1000);
    await rejection;
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("does not treat an unmarked outage as a full pool", async () => {
    dispatch.mockImplementation(
      () => new Response("unavailable", { status: 503 }),
    );
    const answer = await forwardToRender(await segment(), env);
    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("unavailable");
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("never waits for, or wakes overflow for, a film nobody is waiting for", async () => {
    dispatch.mockImplementation(busy);
    for (const waited of [0, 3]) {
      dispatch.mockClear();
      const answer = await forwardToRender(
        await segment(waited, undefined, true),
        env,
      );
      expect(answer.headers.get(SEGMENT_BUSY_HEADER)).toBe("1");
      expect(dispatch.mock.calls.flat()).toEqual(["render-0", "render-1"]);
    }
  });

  it("still returns a retryable refusal when even overflow is full", async () => {
    dispatch.mockImplementation(busy);
    const answer = await forwardToRender(await segment(1), env);
    expect(answer.status).toBe(503);
    expect(answer.headers.get(SEGMENT_BUSY_HEADER)).toBe("1");
    expect(dispatch).toHaveBeenCalledTimes(4);
  });
});
