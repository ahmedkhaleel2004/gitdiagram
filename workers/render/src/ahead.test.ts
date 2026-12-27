import { expect, it, vi } from "vitest";
import { forwardToRender, type RenderEnv } from "./container";
import {
  SEGMENT_AHEAD_HEADER,
  SEGMENT_BUSY_HEADER,
  SEGMENT_PATH,
  SEGMENT_WAITED_HEADER,
  segmentSignature,
} from "./router";

const asked = vi.hoisted(() => [] as string[]);
vi.mock("@cloudflare/containers", () => ({
  Container: class {},
  getContainer: (_namespace: unknown, name: string) => ({
    fetch: async () => {
      asked.push(name);
      return new Response("busy", {
        status: 503,
        headers: { [SEGMENT_BUSY_HEADER]: "1" },
      });
    },
  }),
}));

const env = {
  RENDER_POOL_SIZE: "2",
  RENDER_POOL_OVERFLOW: "2",
  CACHE_KEY_SECRET: "test",
} as RenderEnv;

it.each([0, 3])(
  "never waits, or wakes overflow, for a film nobody is waiting for (%i busy answers)",
  async (waited) => {
    asked.length = 0;
    const job = {
      username: "owner",
      repo: "repo",
      format: "landscape",
      v: "1",
      from: 0,
      to: 150,
      exp: Date.now() + 60_000,
    };
    const answer = await forwardToRender(
      new Request("https://gitdiagram.com" + SEGMENT_PATH, {
        method: "POST",
        body: JSON.stringify(job),
        headers: {
          "X-Video-Segment": await segmentSignature(job, env.CACHE_KEY_SECRET),
          [SEGMENT_WAITED_HEADER]: String(waited),
          [SEGMENT_AHEAD_HEADER]: "1",
        },
      }),
      env,
    );
    expect(answer.headers.get(SEGMENT_BUSY_HEADER)).toBe("1");
    expect(asked).toEqual(["render-0", "render-1"]);
  },
);
