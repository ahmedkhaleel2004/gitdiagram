import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DiagramConnectionLostError } from "~/features/diagram/connection";
import { useDiagramStream } from "~/hooks/diagram/useDiagramStream";

const { streamDiagramGenerationMock } = vi.hoisted(() => ({
  streamDiagramGenerationMock: vi.fn(),
}));

vi.mock("~/features/diagram/api", () => ({
  streamDiagramGeneration: streamDiagramGenerationMock,
}));

describe("useDiagramStream", () => {
  beforeEach(() => {
    streamDiagramGenerationMock.mockReset();
    streamDiagramGenerationMock.mockImplementation(
      async (_params, handlers) => {
        await handlers.onMessage({
          status: "started",
          source_file_count: 12,
          message: "starting",
          cost_summary: {
            kind: "estimate",
            approximate: true,
            amountUsd: 0.0123,
            display: "$0.0123 USD",
            pricingModel: "gpt-5.6-terra",
            usage: {
              inputTokens: 1000,
              outputTokens: 2000,
              totalTokens: 3000,
            },
          },
        });
        await handlers.onMessage({
          status: "explanation_chunk",
          chunk: "Repo details",
        });
        await handlers.onMessage({
          status: "complete",
          cost_summary: {
            kind: "actual",
            approximate: false,
            amountUsd: 0.009,
            display: "$0.0090 USD",
            pricingModel: "gpt-5.6-terra",
            usage: {
              inputTokens: 900,
              outputTokens: 1800,
              totalTokens: 2700,
            },
          },
          diagram: "flowchart TD\nA-->B",
          explanation: "done",
          graph: {
            groups: [],
            nodes: [
              {
                id: "a",
                label: "A",
                type: "component",
                description: null,
                groupId: null,
                path: null,
                shape: null,
              },
            ],
            edges: [],
          },
        });
      },
    );
  });

  it("updates state through stream lifecycle", async () => {
    const onComplete = vi.fn();

    const { result } = renderHook(() =>
      useDiagramStream({
        username: "acme",
        repo: "demo",
        onComplete,
      }),
    );

    await act(async () => {
      await result.current.runGeneration();
    });

    expect(result.current.state.status).toBe("complete");
    expect(result.current.state.diagram).toContain("flowchart TD");
    expect(result.current.state.graph?.nodes).toHaveLength(1);
    expect(result.current.state.costSummary?.kind).toBe("actual");
    expect(result.current.state.sourceFileCount).toBe(12);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(streamDiagramGenerationMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        username: "acme",
        repo: "demo",
        signal: expect.any(AbortSignal),
      }),
    );
    expect(streamDiagramGenerationMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "apiKey",
    );
    expect(streamDiagramGenerationMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "githubPat",
    );
  });

  it("keeps the current phase while recording keep-alives and source coverage", async () => {
    streamDiagramGenerationMock.mockImplementationOnce(
      async (_params, handlers) => {
        await handlers.onMessage({
          status: "explanation",
          source_file_count: 12,
        });
        handlers.onActivity();
      },
    );
    const { result } = renderHook(() =>
      useDiagramStream({
        username: "acme",
        repo: "demo",
        onComplete: vi.fn(),
      }),
    );
    await act(async () => {
      await result.current.runGeneration();
    });
    expect(result.current.state).toMatchObject({
      status: "explanation",
      sourceFileCount: 12,
      startedAt: expect.any(Number),
      lastActivityAt: expect.any(Number),
    });
    expect(result.current.state.explanation).toBeUndefined();
  });

  it("commits multiple explanation chunks at most once per frame", async () => {
    let frameCallback: FrameRequestCallback | null = null;
    const requestFrame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        frameCallback = callback;
        return 42;
      });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(
      () => undefined,
    );

    streamDiagramGenerationMock.mockImplementationOnce(
      async (_params, handlers) => {
        await handlers.onMessage({ status: "explanation_chunk", chunk: "A" });
        await handlers.onMessage({ status: "explanation_chunk", chunk: "B" });
        await handlers.onMessage({ status: "explanation_chunk", chunk: "C" });
      },
    );

    const { result } = renderHook(() =>
      useDiagramStream({
        username: "acme",
        repo: "demo",
        onComplete: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.runGeneration();
    });

    expect(requestFrame).toHaveBeenCalledTimes(1);
    expect(result.current.state.explanation).toBeUndefined();

    act(() => {
      frameCallback?.(0);
    });

    expect(result.current.state.explanation).toBe("ABC");
  });

  it("ignores messages from a generation superseded by a newer run", async () => {
    let releaseFirstRun!: () => void;
    const firstRunBlocked = new Promise<void>((resolve) => {
      releaseFirstRun = resolve;
    });
    let runCount = 0;

    streamDiagramGenerationMock.mockImplementation(
      async (_params, handlers) => {
        runCount += 1;
        const runNumber = runCount;
        if (runNumber === 1) {
          await firstRunBlocked;
        }
        await handlers.onMessage({
          status: "complete",
          diagram: `flowchart TD\nA-->${runNumber}`,
          explanation: `run ${runNumber}`,
        });
      },
    );

    const { result } = renderHook(() =>
      useDiagramStream({
        username: "acme",
        repo: "demo",
        onComplete: vi.fn(),
      }),
    );

    let firstRun!: Promise<unknown>;
    act(() => {
      firstRun = result.current.runGeneration();
    });
    await act(async () => {
      await result.current.runGeneration();
    });

    expect(result.current.state.diagram).toContain("A-->2");

    await act(async () => {
      releaseFirstRun();
      await firstRun;
    });

    expect(result.current.state.diagram).toContain("A-->2");
  });
});

it("cancels the active request and ignores late stream messages", async () => {
  let signal: AbortSignal | undefined;
  let send:
    | ((message: {
        status: string;
        chunk?: string;
        diagram?: string;
      }) => Promise<boolean>)
    | undefined;
  let finish!: () => void;
  streamDiagramGenerationMock.mockImplementation((params, handlers) => {
    signal = params.signal;
    send = handlers.onMessage;
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  const onComplete = vi.fn();
  const { result } = renderHook(() =>
    useDiagramStream({ username: "acme", repo: "demo", onComplete }),
  );
  let pending!: Promise<unknown>;
  act(() => {
    pending = result.current.runGeneration();
  });
  await act(async () => {
    await send?.({ status: "explanation_chunk", chunk: "Repository analysis" });
    await send?.({ status: "graph_sent" });
  });
  act(() => result.current.cancelGeneration());
  expect(signal?.aborted).toBe(true);
  expect(result.current.state.errorCode).toBe("GENERATION_CANCELLED");
  expect(result.current.state.explanation).toBe("Repository analysis");
  let outcome: unknown;
  await act(async () => {
    await send?.({ status: "complete", diagram: "late" });
    finish();
    outcome = await pending;
  });
  expect(outcome).toEqual({ status: "aborted" });
  expect(result.current.state.errorCode).toBe("GENERATION_CANCELLED");
  expect(result.current.state.diagram).toBeUndefined();
  expect(onComplete).not.toHaveBeenCalled();
});

it("retains useful analysis when the server reports a failure", async () => {
  streamDiagramGenerationMock.mockImplementation(async (_params, handlers) => {
    await handlers.onMessage({
      status: "explanation_chunk",
      chunk: "Useful architecture analysis",
    });
    await handlers.onMessage({
      status: "error",
      error: "Connection failed",
      error_code: "STREAM_FAILED",
      failure_stage: "graph",
      used_own_key: false,
      repository_visibility: "public",
    });
  });
  const { result } = renderHook(() =>
    useDiagramStream({
      username: "acme",
      repo: "demo",
      onComplete: () => undefined,
    }),
  );
  let outcome: unknown;
  await act(async () => {
    outcome = await result.current.runGeneration();
  });
  expect(outcome).toEqual({
    status: "error",
    errorCode: "STREAM_FAILED",
    failureStage: "graph",
    usedOwnKey: false,
    visibility: "public",
  });
  expect(result.current.state.status).toBe("error");
  expect(result.current.state.explanation).toBe("Useful architecture analysis");
});

it("ends the run on a failure that says nothing", async () => {
  streamDiagramGenerationMock.mockImplementation(async (_params, handlers) => {
    expect(
      await handlers.onMessage({ status: "error", error_code: "UNKNOWN" }),
    ).toBe(false);
  });
  const { result } = renderHook(() =>
    useDiagramStream({ username: "acme", repo: "demo", onComplete: vi.fn() }),
  );
  await act(async () => {
    await result.current.runGeneration();
  });
  expect(result.current.state).toMatchObject({
    status: "error",
    errorCode: "UNKNOWN",
  });
});

it("replaces a cancelled attempt's buffered overview instead of joining two generations", async () => {
  streamDiagramGenerationMock.mockImplementation(async (_params, handlers) => {
    await handlers.onMessage({
      status: "explanation_chunk",
      chunk: "Abandoned draft",
    });
    await handlers.onMessage({
      status: "explanation",
      explanation: "",
      message: "Retrying a slow model request...",
    });
    await handlers.onMessage({
      status: "explanation_chunk",
      chunk: "Fresh overview",
    });
    await handlers.onMessage({ status: "graph" });
  });
  const { result } = renderHook(() =>
    useDiagramStream({ username: "acme", repo: "demo", onComplete: vi.fn() }),
  );
  await act(async () => {
    await result.current.runGeneration();
  });
  expect(result.current.state.explanation).toBe("Fresh overview");
});

describe("when the connection is lost", () => {
  const run = { sessionId: "run-1", cancelToken: "token-1" };
  const lost = () => Promise.reject(new DiagramConnectionLostError(run));
  const setup = () => {
    const onComplete = vi.fn();
    const { result } = renderHook(() =>
      useDiagramStream({ username: "acme", repo: "demo", onComplete }),
    );
    let outcome: unknown;
    const start = () =>
      act(async () => {
        outcome = await result.current.runGeneration();
      });
    return { result, onComplete, start, outcome: () => outcome };
  };
  const lostRuns = () =>
    streamDiagramGenerationMock.mock.calls.map(([params]) => params.lostRun);

  it("says so, keeps the overview, and has only the next try look for the run", async () => {
    streamDiagramGenerationMock.mockReset();
    streamDiagramGenerationMock.mockImplementation(
      async (_params, handlers) => {
        await handlers.onMessage({
          status: "explanation_chunk",
          chunk: "Part",
        });
        return lost();
      },
    );
    const { result, start, outcome, onComplete } = setup();
    await start();
    expect(result.current.state).toMatchObject({
      status: "error",
      errorCode: "CONNECTION_LOST",
      explanation: "Part",
    });
    expect(outcome()).toEqual({
      status: "error",
      errorCode: "CONNECTION_LOST",
      failureStage: "stream",
    });
    expect(onComplete).not.toHaveBeenCalled();
    // Nothing starts by itself.
    expect(streamDiagramGenerationMock).toHaveBeenCalledTimes(1);

    streamDiagramGenerationMock.mockImplementation(
      async (_params, handlers) => {
        await handlers.onMessage({ status: "complete", diagram: "A-->B" });
      },
    );
    await start();
    expect(result.current.state.status).toBe("complete");
    // A Regenerate after that wants a new diagram, not that run's.
    await start();
    expect(lostRuns()).toEqual([undefined, run, undefined]);
  });

  it("still looks for the run after a second tap, or a stop during the look", async () => {
    streamDiagramGenerationMock.mockReset();
    streamDiagramGenerationMock.mockImplementationOnce(lost);
    // Looking, until it is stopped.
    streamDiagramGenerationMock.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve()),
        ),
    );
    const { result, start } = setup();
    await start();
    act(() => {
      void result.current.runGeneration();
      void result.current.runGeneration();
    });
    act(() => result.current.cancelGeneration());
    act(() => void result.current.runGeneration());
    expect(lostRuns()).toEqual([undefined, run, run, run]);
  });

  it("forgets the run once the server has begun another", async () => {
    streamDiagramGenerationMock.mockReset();
    streamDiagramGenerationMock.mockImplementationOnce(lost);
    streamDiagramGenerationMock.mockImplementation(
      async (_params, handlers) => {
        handlers.onActivity();
        await handlers.onMessage({ status: "error", error: "Failed" });
      },
    );
    const { start } = setup();
    await start();
    await start();
    await start();
    expect(lostRuns()).toEqual([undefined, run, undefined]);
  });

  it("forgets the run once a stored diagram is shown instead", async () => {
    streamDiagramGenerationMock.mockReset();
    streamDiagramGenerationMock.mockImplementation(lost);
    const { result, start } = setup();
    await start();
    act(() =>
      result.current.setState({ status: "complete", diagram: "Stored" }),
    );
    await start();
    expect(lostRuns()).toEqual([undefined, undefined]);
  });

  it("keeps a finished drawing, and says only that it may not be saved", async () => {
    streamDiagramGenerationMock.mockReset();
    streamDiagramGenerationMock.mockImplementation(
      async (_params, handlers) => {
        await handlers.onMessage({
          status: "diagram_compiling",
          diagram: "A-->B",
        });
        return lost();
      },
    );
    const { result, start, outcome, onComplete } = setup();
    await start();
    expect(result.current.state).toMatchObject({
      status: "complete",
      diagram: "A-->B",
      saveUnconfirmed: true,
      persistenceWarning: expect.stringContaining("lost the connection"),
    });
    expect(result.current.state.error).toBeUndefined();
    // Not known to be stored, so nothing is offered to link to.
    expect(result.current.state.publicCopyAt).toBeUndefined();
    expect(outcome()).toEqual({ status: "complete" });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("leaves a newer run alone when an older one is lost", async () => {
    let loseFirst!: (error: Error) => void;
    streamDiagramGenerationMock.mockReset();
    streamDiagramGenerationMock.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (loseFirst = reject)),
    );
    streamDiagramGenerationMock.mockImplementation(
      async (_params, handlers) => {
        await handlers.onMessage({ status: "complete", diagram: "Newer" });
      },
    );
    const { result, start } = setup();
    let first!: Promise<unknown>;
    act(() => {
      first = result.current.runGeneration();
    });
    await start();
    await act(async () => {
      loseFirst(new DiagramConnectionLostError(run));
      expect(await first).toEqual({ status: "aborted" });
    });
    expect(result.current.state).toMatchObject({
      status: "complete",
      diagram: "Newer",
    });
  });
});
