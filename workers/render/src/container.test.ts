import { afterEach, describe, expect, it, vi } from "vitest";
import { forwardToRender, type RenderEnv } from "./container";
import {
  GENERATE_PATH,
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

async function segment(waited = 0, signal?: AbortSignal) {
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
    },
    signal,
  });
}

afterEach(() => {
  dispatch.mockReset();
  vi.useRealTimers();
});

describe("container routes", () => {
  it("runs generation on its own instance and the rest on the render pool", async () => {
    dispatch.mockImplementation(() => new Response("accepted"));
    const ask = (path: string) =>
      forwardToRender(
        new Request(`https://gitdiagram.com${path}`, {
          method: "POST",
          body: "{}",
        }),
        { ...env, GENERATE: {} } as RenderEnv,
      );
    for (const path of [
      GENERATE_PATH,
      `${GENERATE_PATH}/`,
      "/api/video/render",
      "/api/internal/diagram-layout",
    ])
      await ask(path);
    expect(dispatch.mock.calls.flat()).toEqual([
      "generate",
      "generate",
      "render-0",
      "render-0",
    ]);
    // A segment nobody signed starts nothing.
    dispatch.mockClear();
    for (const path of [SEGMENT_PATH, `${SEGMENT_PATH}/`])
      expect((await ask(path)).ok).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });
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
    vi.useFakeTimers();
    dispatch.mockImplementation((name) =>
      name === "render-2" ? new Response("accepted") : busy(),
    );
    const pending = forwardToRender(await segment(), env);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(1000);
    const answer = await pending;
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

  it("still returns a retryable refusal when even overflow is full", async () => {
    dispatch.mockImplementation(busy);
    const answer = await forwardToRender(await segment(1), env);
    expect(answer.status).toBe(503);
    expect(answer.headers.get(SEGMENT_BUSY_HEADER)).toBe("1");
    expect(dispatch).toHaveBeenCalledTimes(4);
  });
});
