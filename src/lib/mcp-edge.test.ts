// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEdgeHandler,
  type EdgeWorkerEnv,
} from "../../cloudflare/edge-handler";
import type { RecordedMcpAnswers } from "./mcp-edge";

// How the edge Worker serves MCP requests around the recorded answers: what
// still reaches the site's Worker, and what is counted. That the answers are
// the server's own is src/server/mcp/record-edge-answers.test.ts.

const RECORDED: RecordedMcpAnswers = {
  index: {
    "none ping": 0,
    "2025-06-18 ping": 0,
    "2025-06-18 initialize": 1,
    "2025-06-18 notifications/initialized": 2,
  },
  answers: [
    {
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: ['data: {"id":', "}\n\n"],
    },
    { status: 200, headers: {}, body: ["hello ", ""] },
    { status: 202, headers: {}, body: null },
  ],
};
const HEADERS = { "X-Content-Type-Options": "nosniff" };
const PING = { jsonrpc: "2.0", id: "a$&", method: "ping" };
const HANDSHAKE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "claude-code", version: "2" },
  },
};
const CALL = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "find_repository_diagrams", arguments: { query: "x" } },
};

function setup(env: Partial<EdgeWorkerEnv> = {}) {
  const edge = createEdgeHandler({ buildId: "b" }, HEADERS, RECORDED);
  const reached: string[] = [];
  const site = vi.fn(async (request: Request) => {
    reached.push(await request.text());
    return new Response("from the site");
  });
  const pending: Promise<unknown>[] = [];
  const send = async (message: unknown, headers: HeadersInit = {}) => {
    const body = JSON.stringify(message);
    const response = await edge.fetch(
      new Request("https://gitdiagram.com/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "content-length": String(body.length),
          "mcp-protocol-version": "2025-06-18",
          ...headers,
        },
        body,
      }),
      { SITE: { fetch: site }, ...env },
      { waitUntil: (promise) => void pending.push(promise) },
    );
    const text = await response.text();
    await Promise.all(pending.splice(0));
    return { response, text };
  };
  return { send, site, reached };
}

describe("MCP requests at the edge Worker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends every handshake on to the server, which counts it", async () => {
    const { send, reached } = setup();
    for (let session = 0; session < 3; session += 1) {
      const { response, text } = await send(HANDSHAKE);
      expect(text).toBe("hello 1");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect(reached).toEqual(Array(3).fill(JSON.stringify(HANDSHAKE)));
  });

  it("sends one other request on when none has been for 15 seconds", async () => {
    const { send, site } = setup();
    expect((await send(PING)).text).toBe('data: {"id":"a$&"}\n\n');
    expect(site).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(14_999);
    await send(PING);
    expect(
      (await send({ jsonrpc: "2.0", method: "notifications/initialized" }))
        .response.status,
    ).toBe(202);
    expect(site).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await send(PING);
    expect(site).toHaveBeenCalledTimes(2);
  });

  it("leaves a tool call to the server, body and all", async () => {
    const { send, reached } = setup();
    expect((await send(CALL)).text).toBe("from the site");
    expect(reached).toEqual([JSON.stringify(CALL)]);
  });

  it("answers while the server is down, and logs a session it could not count", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const fetch of [
      async () => Promise.reject(new Error("down")),
      async () => new Response("", { status: 503 }),
    ]) {
      const { send } = setup({ SITE: { fetch } });
      expect((await send(HANDSHAKE)).text).toBe("hello 1");
      expect(error).toHaveBeenLastCalledWith(
        expect.stringContaining('"event":"edge.mcp_onward_failed"'),
      );
    }
    expect(error).toHaveBeenCalledTimes(2);
  });

  it("counts a known agent's request once, here or at the site", async () => {
    const counted = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json([]),
    );
    vi.stubGlobal("fetch", counted);
    const { send, site } = setup({
      UPSTASH_REDIS_REST_URL: "https://state.test",
      UPSTASH_REDIS_REST_TOKEN: "t",
    });
    const agent = { "user-agent": "Claude-User/1.0" };
    await send(PING, agent);
    expect(site).toHaveBeenCalledTimes(1);
    expect(counted).not.toHaveBeenCalled();
    await send(PING, agent);
    await send(PING);
    expect(site).toHaveBeenCalledTimes(1);
    expect(counted).toHaveBeenCalledTimes(1);
    expect(String(counted.mock.calls[0]?.[1].body)).toContain(
      "Claude-User@mcp",
    );
  });

  it("answers nothing itself once MCP_FROM_SERVER is set", async () => {
    const { send, reached } = setup({ MCP_FROM_SERVER: "1" });
    expect((await send(PING)).text).toBe("from the site");
    expect(reached).toEqual([JSON.stringify(PING)]);
  });
});
