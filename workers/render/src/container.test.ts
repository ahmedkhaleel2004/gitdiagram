import { afterEach, describe, expect, it, vi } from "vitest";
import { forwardToRender, type RenderEnv, warmContainers } from "./container";
import {
  LAYOUT_BUSY_HEADER,
  renderInstance,
  SEGMENT_BUSY_HEADER,
  SEGMENT_PATH,
  SEGMENT_WAITED_HEADER,
  segmentSignature,
} from "./router";

const dispatch = vi.hoisted(() => vi.fn<(name: string) => Response>());
/** Every request sent to an instance, and every instance warmed. */
const sent = vi.hoisted((): { name: string; request: Request }[] => []);
const warmed = vi.hoisted((): string[] => []);
vi.mock("@cloudflare/containers", () => ({
  Container: class {},
  getContainer: (_namespace: unknown, name: string) => ({
    fetch: (request: Request) => {
      sent.push({ name, request });
      return dispatch(name);
    },
    warm: async () => {
      warmed.push(name);
      return true;
    },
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
  sent.length = 0;
  warmed.length = 0;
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

describe("the layout instance", () => {
  const pool = { ...env, RENDER_POOL_SIZE: "5" } as RenderEnv;
  const ask = (repo = "demo") =>
    JSON.stringify({ username: "acme", repo, format: "layout", version: "v" });
  const post = (path: string, body: string) =>
    new Request("https://gitdiagram.com" + path, {
      method: "POST",
      body,
      headers: { authorization: "Bearer secret" },
    });
  const layout = (body = ask()) =>
    forwardToRender(post("/api/internal/diagram-layout", body), pool);
  const drain = () =>
    forwardToRender(
      new Request("https://gitdiagram.com/api/internal/browse-index/drain", {
        headers: { authorization: "Bearer secret" },
      }),
      pool,
    );
  const refusal = (headers?: HeadersInit) => () =>
    new Response("refused", { status: 503, headers });

  it("lays out every diagram and drains the browse index", async () => {
    dispatch.mockImplementation(() => new Response("ok"));
    for (let index = 0; index < 10; index++) await layout(ask(`r-${index}`));
    const answer = await drain();
    expect(await answer.text()).toBe("ok");
    expect(answer.headers.get("X-Render-Instance")).toBe("layout");
    expect(new Set(dispatch.mock.calls.flat())).toEqual(
      new Set(["render-layout"]),
    );
    expect(sent.at(-1)!.request.method).toBe("GET");
    expect(sent.at(-1)!.request.headers.get("authorization")).toBe(
      "Bearer secret",
    );
  });

  it("sends a layout it has no room for, whole, to the diagram's pool instance", async () => {
    const busyAnswer = refusal({ [LAYOUT_BUSY_HEADER]: "1" })();
    const cancelled = vi.spyOn(busyAnswer.body!, "cancel");
    dispatch.mockImplementation((name) => {
      if (name === "render-layout") return busyAnswer;
      // The first answer is let go before another container is woken.
      expect(cancelled).toHaveBeenCalledOnce();
      return new Response("laid out");
    });
    const answer = await layout();
    expect(await answer.text()).toBe("laid out");
    const hashed = `render-${renderInstance(ask(), 5)}`;
    expect(sent.map(({ name }) => name)).toEqual(["render-layout", hashed]);
    // Each instance can read its own body: neither was sent a used one.
    for (const { request } of sent) {
      expect(await request.text()).toBe(ask());
      expect(request.headers.get("authorization")).toBe("Bearer secret");
    }
  });

  it("does not wake the pool for a layout that failed for another reason", async () => {
    dispatch.mockImplementation(refusal());
    const answer = await layout();
    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("refused");
    expect(dispatch.mock.calls.flat()).toEqual(["render-layout"]);
  });

  it("never runs a drain that failed a second time", async () => {
    // Marked, so only the route keeps it from being sent on.
    dispatch.mockImplementation(refusal({ [LAYOUT_BUSY_HEADER]: "1" }));
    expect((await drain()).status).toBe(503);
    expect(dispatch.mock.calls.flat()).toEqual(["render-layout"]);
  });

  it("is started on a new image with the others", async () => {
    await warmContainers(
      { ...env, RENDER_IMAGE: "new" } as RenderEnv,
      "https://gitdiagram.com",
    );
    expect(warmed.sort()).toEqual([
      "render-0",
      "render-1",
      "render-2",
      "render-3",
      "render-layout",
    ]);
  });

  it("never gets a film: they still spread over the pool", async () => {
    dispatch.mockImplementation(() => new Response("film"));
    for (let index = 0; index < 40; index++)
      await forwardToRender(
        post("/api/video/render", ask(`repo-${index}`)),
        pool,
      );
    expect([...new Set(dispatch.mock.calls.flat())].sort()).toEqual(
      [0, 1, 2, 3, 4].map((index) => `render-${index}`),
    );
  });
});
