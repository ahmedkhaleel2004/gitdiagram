// @vitest-environment node
import { describe, expect, it } from "vitest";

import { readSSEStream } from "~/features/diagram/sse";

/** A stream that sends each chunk as its own read; `open` leaves it unclosed. */
function body(chunks: Uint8Array[], open = false) {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (!open) controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, cancelled: () => cancelled };
}

describe("readSSEStream", () => {
  it("decodes characters split across reads and flushes a final unterminated event", async () => {
    const bytes = new TextEncoder().encode(
      'data: {"status":"a","message":"café"}\r\n\r\ndata: {"status":"b"}',
    );
    // Split inside the two-byte "é".
    const split = bytes.indexOf(0xc3) + 1;
    const { stream } = body([bytes.slice(0, split), bytes.slice(split)]);

    const seen: Array<{ status: string; message?: string }> = [];
    const outcome = await readSSEStream<{ status: string; message?: string }>(
      stream,
      (message) => void seen.push(message),
    );
    expect(outcome).toBe("ended");
    expect(seen).toEqual([{ status: "a", message: "café" }, { status: "b" }]);
  });

  it("stops and cancels the stream when the handler says so", async () => {
    const encoder = new TextEncoder();
    const { stream, cancelled } = body(
      [encoder.encode('data: {"status":"a"}\n\ndata: {"status":"b"}\n\n')],
      true,
    );
    const seen: string[] = [];
    const outcome = await readSSEStream<{ status: string }>(
      stream,
      (message) => {
        seen.push(message.status);
        return false;
      },
    );
    expect(outcome).toBe("stopped");
    expect(seen).toEqual(["a"]);
    expect(cancelled()).toBe(true);
  });

  it("cancels the stream and passes on a handler's error", async () => {
    const { stream, cancelled } = body(
      [new TextEncoder().encode('data: {"status":"a"}\n\n')],
      true,
    );
    await expect(
      readSSEStream(stream, () => {
        throw new Error("bad event");
      }),
    ).rejects.toThrow("bad event");
    expect(cancelled()).toBe(true);
  });

  it("ignores malformed lines, other fields and empty data", async () => {
    const { stream } = body([
      new TextEncoder().encode(
        "event: custom\n" +
          "data: {not-json}\n" +
          "data:\n" +
          'data: {"status":"complete"}\n\n',
      ),
    ]);
    const seen: unknown[] = [];
    await readSSEStream(stream, (message) => void seen.push(message));
    expect(seen).toEqual([{ status: "complete" }]);
  });
});
