import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetLegacyCredentialMigrationForTests } from "~/features/credentials/api";
import { streamDiagramGeneration } from "~/features/diagram/api";
import { DiagramConnectionLostError } from "~/features/diagram/connection";
import type {
  DiagramStateResponse,
  DiagramStreamMessage,
} from "~/features/diagram/types";

type Look = "none" | "this run" | "older" | "failed" | "offline" | "hang";

const DRAWN: DiagramStreamMessage = {
  status: "diagram_compiling",
  diagram: "flowchart TD\nA-->B",
};

/** The server and the network, played by hand; the clock is vitest's. */
function play(options: { answers?: boolean } = {}) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const requests: string[] = [];
  const cancelled: string[] = [];
  let sessionId = "";
  let look: Look = "none";
  const stored = (): Partial<DiagramStateResponse> => {
    if (look === "none") return { diagram: null, latestSessionAudit: null };
    const audit = {
      sessionId: look === "older" ? "another-run" : sessionId,
      status: look === "failed" ? "failed" : "succeeded",
    };
    return {
      diagram: `flowchart TD\n${look}`,
      latestSessionAudit: audit as DiagramStateResponse["latestSessionAudit"],
      lastSuccessfulAt: "2026-09-01T00:00:00.000Z",
      visibility: "public",
    };
  };
  const hang = (init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const abort = () => reject(new DOMException("Aborted", "AbortError"));
      if (init?.signal?.aborted) abort();
      init?.signal?.addEventListener("abort", abort);
    });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit): Promise<Response> => {
      requests.push(url);
      const body = JSON.parse(String(init?.body)) as { session_id: string };
      if (url === "/api/generate/cancel") {
        cancelled.push(body.session_id);
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url === "/api/diagram-state") {
        if (look === "hang") return hang(init);
        if (look === "offline")
          return Promise.reject(new TypeError("Failed to fetch"));
        return Promise.resolve(Response.json(stored()));
      }
      sessionId = body.session_id;
      if (options.answers === false) return hang(init);
      const stream = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
          init?.signal?.addEventListener("abort", () =>
            value.error(new DOMException("Aborted", "AbortError")),
          );
        },
      });
      return Promise.resolve(new Response(stream));
    }),
  );

  const messages: DiagramStreamMessage[] = [];
  const startedAt = Date.now();
  let ended: { seconds: number; error?: unknown } | undefined;
  const start = (
    params: Partial<Parameters<typeof streamDiagramGeneration>[0]> = {},
  ) => {
    const end = (error?: unknown) => {
      ended = { seconds: (Date.now() - startedAt) / 1000, error };
    };
    void streamDiagramGeneration(
      { username: "acme", repo: "demo", ...params },
      { onMessage: (message) => void messages.push(message) },
    ).then(() => end(), end);
  };
  const write = (text: string) =>
    controller.enqueue(new TextEncoder().encode(text));
  return {
    start,
    say: (message: DiagramStreamMessage) =>
      write(`data: ${JSON.stringify(message)}\n\n`),
    keepAlive: () => write(": keep-alive\n\n"),
    drop: () => controller.error(new TypeError("network error")),
    close: () => controller.close(),
    store: (next: Look) => (look = next),
    messages,
    cancelled,
    ended: () => ended,
    session: () => sessionId,
    looks: () => requests.filter((url) => url === "/api/diagram-state").length,
    streams: () =>
      requests.filter((url) => url === "/api/generate/stream").length,
  };
}

const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000);
/** The clock moves on and nothing runs, as while a computer sleeps. */
const sleep = (count: number) => vi.setSystemTime(Date.now() + count * 1000);
const setOnline = (value: boolean) =>
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(value);
const networkIsBack = () => {
  setOnline(true);
  window.dispatchEvent(new Event("online"));
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  resetLegacyCredentialMigrationForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a connection that goes silent", () => {
  const stages: Array<[string, DiagramStreamMessage[]]> = [
    ["after its first byte", []],
    ["during the overview", [{ status: "explanation_chunk", chunk: "Part" }]],
    ["after the graph", [DRAWN]],
  ];
  it.each(stages)("is given up after 35 s %s", async (_, said) => {
    const run = play();
    run.start();
    await seconds(0);
    run.keepAlive();
    said.forEach(run.say);
    await seconds(34);
    expect(run.ended()).toBeUndefined();
    expect(run.looks()).toBe(0);
    await seconds(2);
    expect(run.ended()?.error).toBeInstanceOf(DiagramConnectionLostError);
    expect(run.ended()?.seconds).toBeLessThanOrEqual(36);
    expect([run.looks(), run.streams()]).toEqual([1, 1]);
    expect(run.cancelled).toEqual([run.session()]);
  });

  it("is given up when the server never answers at all", async () => {
    const run = play({ answers: false });
    run.start();
    await seconds(36);
    expect(run.ended()?.error).toBeInstanceOf(DiagramConnectionLostError);
    expect(run.streams()).toBe(1);
  });

  it("ends in the run's stored diagram, and cancels nothing", async () => {
    const run = play();
    run.start();
    await seconds(0);
    run.store("this run");
    await seconds(36);
    expect(run.ended()).toMatchObject({ error: undefined });
    expect(run.messages).toEqual([
      expect.objectContaining({
        status: "complete",
        diagram: "flowchart TD\nthis run",
        generated_at: "2026-09-01T00:00:00.000Z",
        repository_visibility: "public",
      }),
    ]);
    expect(run.cancelled).toEqual([]);
  });

  it.each<Look>(["older", "failed"])(
    "never passes an older diagram for this run's (%s)",
    async (look) => {
      const run = play();
      run.start();
      await seconds(0);
      run.store(look);
      await seconds(36);
      expect(run.ended()?.error).toBeInstanceOf(DiagramConnectionLostError);
      expect(run.messages).toEqual([]);
    },
  );

  it("does not wait for ever on the look either", async () => {
    const run = play();
    run.start();
    await seconds(0);
    run.store("hang");
    await seconds(47);
    expect(run.ended()?.error).toBeInstanceOf(DiagramConnectionLostError);
  });

  it("shows nothing of a run that was stopped during the look", async () => {
    const run = play();
    const stop = new AbortController();
    run.start({ signal: stop.signal });
    await seconds(0);
    run.store("hang");
    await seconds(36);
    stop.abort();
    await seconds(10);
    expect(run.ended()).toMatchObject({ error: undefined });
    expect(run.messages).toEqual([]);
  });
});

describe("a healthy run", () => {
  const finish = async (run: ReturnType<typeof play>, looks = 0) => {
    run.say({ status: "complete", diagram: "Done" });
    run.close();
    await seconds(0);
    expect(run.ended()).toMatchObject({ error: undefined });
    expect(run.messages.at(-1)?.diagram).toBe("Done");
    expect([run.looks(), run.cancelled.length]).toEqual([looks, 0]);
  };

  it("may send nothing but keep-alives for 2 minutes", async () => {
    const run = play();
    run.start();
    await seconds(0);
    for (let i = 0; i < 8; i++) {
      await seconds(15);
      run.keepAlive();
    }
    await finish(run);
  });

  it("may lose one keep-alive", async () => {
    const run = play();
    run.start();
    await seconds(30);
    run.keepAlive();
    await seconds(1);
    await finish(run);
  });

  it("survives 5 minutes in a hidden tab whose timers run once a minute", async () => {
    const run = play();
    run.start();
    await seconds(0);
    for (let minute = 0; minute < 5; minute++) {
      for (let i = 0; i < 4; i++) {
        sleep(15);
        run.keepAlive();
        await vi.advanceTimersByTimeAsync(0);
      }
      await seconds(1);
    }
    await finish(run);
  });

  it("survives a frozen page: what waited is read before anything is judged", async () => {
    const run = play();
    run.start();
    await seconds(5);
    sleep(300);
    await seconds(1);
    expect(run.ended()).toBeUndefined();
    run.keepAlive();
    await seconds(14);
    await finish(run);
  });

  it("survives 10 s offline, in which a keep-alive was lost", async () => {
    const run = play();
    run.start();
    await seconds(10);
    setOnline(false);
    await seconds(10);
    networkIsBack();
    await seconds(10);
    run.keepAlive();
    await seconds(15);
    // Asked once whether it had ended; it had not, and was left alone.
    await finish(run, 1);
  });
});

describe("a page that is back", () => {
  it("shows a run that finished meanwhile within seconds", async () => {
    const run = play();
    run.start();
    await seconds(5);
    run.store("this run");
    sleep(120);
    await seconds(5);
    expect(run.messages).toEqual([
      expect.objectContaining({ status: "complete" }),
    ]);
    expect([run.looks(), run.cancelled.length]).toEqual([1, 0]);
  });

  it("gives an unfinished run one more keep-alive's time, then says so", async () => {
    const run = play();
    run.start();
    await seconds(5);
    sleep(120);
    await seconds(18);
    expect(run.ended()).toBeUndefined();
    await seconds(5);
    expect(run.ended()?.error).toBeInstanceOf(DiagramConnectionLostError);
    expect([run.looks(), run.streams()]).toEqual([2, 1]);
  });

  it("is not kept waiting by a network that comes and goes", async () => {
    const run = play();
    run.start();
    for (let i = 0; i < 10; i++) {
      await seconds(4);
      networkIsBack();
    }
    expect(run.ended()?.error).toBeInstanceOf(DiagramConnectionLostError);
  });

  it("drops cleanly while offline and looks once the network is there", async () => {
    const run = play();
    run.start();
    await seconds(5);
    setOnline(false);
    run.drop();
    await seconds(10);
    expect(run.looks()).toBe(0);
    run.store("this run");
    networkIsBack();
    await seconds(0);
    expect(run.messages.at(-1)?.status).toBe("complete");
  });
});

describe("a connection that drops cleanly", () => {
  const stages: Array<[string, DiagramStreamMessage[]]> = [
    ["before any message", []],
    ["during the overview", [{ status: "explanation_chunk", chunk: "Part" }]],
    ["after the graph", [DRAWN]],
  ];
  it.each(stages)("is reported within seconds %s", async (_, said) => {
    for (const cut of ["drop", "close"] as const) {
      const run = play();
      run.start();
      await seconds(0);
      said.forEach(run.say);
      await seconds(0);
      run[cut]();
      await seconds(4);
      expect(run.ended()?.error).toBeInstanceOf(DiagramConnectionLostError);
      expect(run.ended()?.seconds).toBeLessThanOrEqual(4);
      expect([run.looks(), run.streams()]).toEqual([1, 1]);
      expect(run.cancelled).toEqual([run.session()]);
    }
  });

  it("gives the server a moment to store a drawn diagram", async () => {
    const run = play();
    run.start();
    await seconds(0);
    run.say(DRAWN);
    await seconds(0);
    run.drop();
    await seconds(1);
    run.store("this run");
    await seconds(3);
    expect(run.messages.at(-1)?.status).toBe("complete");
    expect(run.cancelled).toEqual([]);
  });
});

describe("the next try after a lost connection", () => {
  const lostRun = { sessionId: "lost-run", cancelToken: "token" };

  it("shows the lost run's diagram instead of paying for another", async () => {
    const run = play();
    // The stored diagram carries the lost run's session.
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        diagram: "Found",
        latestSessionAudit: { sessionId: "lost-run", status: "succeeded" },
      }),
    );
    run.start({ lostRun });
    await seconds(0);
    expect(run.messages).toEqual([
      expect.objectContaining({ status: "complete", diagram: "Found" }),
    ]);
    expect([run.streams(), run.cancelled.length]).toEqual([0, 0]);
  });

  it("stops the lost run before starting one new one", async () => {
    const run = play();
    run.start({ lostRun });
    await seconds(0);
    expect(run.cancelled).toEqual(["lost-run"]);
    expect(run.streams()).toBe(1);
    expect(run.session()).not.toBe("lost-run");
  });

  it("starts nothing while it cannot find out", async () => {
    const run = play();
    run.store("offline");
    run.start({ lostRun });
    await seconds(3);
    expect(run.ended()?.error).toMatchObject({ run: lostRun });
    expect(run.streams()).toBe(0);
  });
});
